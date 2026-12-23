"""--dry-run: no network. Every message the simulator would send is written as one JSON line.

A tiny pretend backend answers, just enough to keep the simulator moving: it numbers orders,
suggests the nearest free driver by road distance, and answers assign/accept/pickup/deliver.
It is NOT the real backend and makes no claim about how the real one behaves.
"""
import json
from datetime import datetime, timedelta
from typing import TextIO

from sim.backend import BackendError
from sim.geo import LatLng
from sim.roadgraph import RoadNetwork

# A fixed fake wall clock, so sent_at (normally real time) is the same on every run.
FAKE_EPOCH_MS = 1_766_400_000_000
FAKE_ACCURACY_LIMIT_M = 50   # the real server ignores readings above this for last_loc (§4.1)


class DryRunBackend:
    def __init__(self, net: RoadNetwork, out: TextIO) -> None:
        self.net = net
        self.out = out
        self._tick = 0
        self._lines = 0
        self._inbox: list[dict] = []
        self._sim_now: datetime | None = None
        self._positions: dict[str, LatLng] = {}
        self._driver_status: dict[str, str] = {}
        self._orders: dict[str, dict] = {}

    def set_tick(self, tick: int) -> None:
        self._tick = tick

    async def start(self, reset_body: dict) -> None:
        self._emit("rest", method="POST", path="/api/admin/reset", body=reset_body)
        self._driver_status = {d["id"]: "free" for d in reset_body["drivers"]}

    async def stop(self) -> None:
        self.out.flush()

    def poll_messages(self) -> list[dict]:
        messages, self._inbox = self._inbox, []
        return messages

    async def wait_for_clock(self, sim_now: str) -> None:
        """Nothing to wait for: send_ws has saved it."""

    def _emit(self, channel: str, **fields: object) -> None:
        self._lines += 1
        line = {"n": self._lines, "tick": self._tick, "channel": channel, **fields}
        self.out.write(json.dumps(line, separators=(",", ":")) + "\n")

    # --- websocket --------------------------------------------------------------------------

    async def send_ws(self, message: dict) -> None:
        if message["type"] == "gps_batch":
            message["sent_at"] = FAKE_EPOCH_MS + self._tick * 1000
            self._remember_positions(message["points"])
        elif message["type"] == "clock":
            self._sim_now = datetime.fromisoformat(message["sim_now"])
        self._emit("ws", msg=message)

    def _remember_positions(self, points: list[dict]) -> None:
        for p in points:
            if p["accuracy_m"] <= FAKE_ACCURACY_LIMIT_M:
                self._positions[p["driver_id"]] = (p["lat"], p["lng"])

    # --- REST -------------------------------------------------------------------------------

    async def create_order(self, body: dict) -> dict:
        self._emit("rest", method="POST", path="/api/orders", body=body)
        if self._sim_now is not None and datetime.fromisoformat(body["deadline"]) <= self._sim_now:
            raise BackendError(422, "bad_deadline", "deadline must be after sim_now")
        order_id = f"O{len(self._orders) + 1:05d}"
        order = {"id": order_id, "status": "created", "pickup": body["pickup"], "dropoff": body["dropoff"],
                 "deadline": body["deadline"], "driver_id": None, "scenario_ref": body.get("scenario_ref")}
        self._orders[order_id] = order
        return dict(order)

    async def suggestions(self, order_id: str, mode: str) -> dict:
        self._emit("rest", method="POST", path=f"/api/orders/{order_id}/suggestions", body={"mode": mode})
        order = self._order(order_id, "created")
        pickup_node = self.net.nearest_node((order["pickup"]["lat"], order["pickup"]["lng"]))
        to_pickup = self.net.lengths_to(pickup_node)
        ranked = sorted(
            (to_pickup[self.net.nearest_node(pos)], driver_id)
            for driver_id, pos in self._positions.items() if self._driver_status.get(driver_id) == "free"
        )
        return {"order_id": order_id, "source": "rule", "suggestions": [
            {"rank": i, "driver_id": driver_id, "distance_to_pickup_m": round(dist), "reason": "nearest free driver"}
            for i, (dist, driver_id) in enumerate(ranked[:3], start=1)]}

    async def assign(self, order_id: str, driver_id: str, source: str) -> dict:
        self._emit("rest", method="POST", path=f"/api/orders/{order_id}/assign",
                   body={"driver_id": driver_id, "source": source})
        order = self._order(order_id, "created")
        if self._driver_status.get(driver_id) != "free":
            raise BackendError(409, "driver_not_free", f"Driver {driver_id} is not free.")
        order.update(status="assigned", driver_id=driver_id)
        self._driver_status[driver_id] = "offered"
        expires = (self._sim_now + timedelta(seconds=30)).isoformat() if self._sim_now else None
        offer = {"type": "offer", "order_id": order_id, "driver_id": driver_id,
                 "pickup": order["pickup"], "dropoff": order["dropoff"], "expires_at": expires}
        self._emit("ws_in", msg=offer)
        self._inbox.append(offer)
        return {"order": dict(order), "assignment_id": len(self._orders), "expires_at": expires}

    async def order_action(self, order_id: str, action: str, body: dict) -> dict:
        self._emit("rest", method="POST", path=f"/api/orders/{order_id}/{action}", body=body)
        driver_id = body["driver_id"]
        order = self._orders.get(order_id)
        if order is None or order["driver_id"] != driver_id:
            raise BackendError(409, "bad_status", f"{order_id} is not assigned to {driver_id}")
        handler = {"accept": self._accept, "reject": self._reject, "pickup": self._pickup, "deliver": self._deliver}
        handler[action](order, driver_id)
        return dict(order)

    async def get_driver(self, driver_id: str) -> dict:
        self._emit("rest", method="GET", path=f"/api/drivers/{driver_id}", body=None)
        order = next((o for o in self._orders.values()
                      if o["driver_id"] == driver_id and o["status"] in ("assigned", "picked_up")), None)
        return {"id": driver_id, "status": self._driver_status.get(driver_id), "current_order": order}

    def _accept(self, order: dict, driver_id: str) -> None:
        self._require(order, "assigned")
        self._driver_status[driver_id] = "busy"

    def _reject(self, order: dict, driver_id: str) -> None:
        self._require(order, "assigned")
        order.update(status="created", driver_id=None)
        self._driver_status[driver_id] = "free"

    def _pickup(self, order: dict, driver_id: str) -> None:
        self._require(order, "assigned")
        order["status"] = "picked_up"

    def _deliver(self, order: dict, driver_id: str) -> None:
        self._require(order, "picked_up")
        order["status"] = "delivered"
        self._driver_status[driver_id] = "free"

    @staticmethod
    def _require(order: dict, status: str) -> None:
        if order["status"] != status:
            raise BackendError(409, "bad_status", f"{order['id']} is {order['status']}, not {status}")

    def _order(self, order_id: str, status: str) -> dict:
        order = self._orders.get(order_id)
        if order is None:
            raise BackendError(404, "not_found", f"No order {order_id}")
        self._require(order, status)
        return order
