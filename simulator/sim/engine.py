"""The tick loop: one GPS update per driver per real second, sim time moving `speed` seconds per tick."""
import asyncio
import itertools
import math
import random
import time
from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import timedelta

from sim.backend import Backend, BackendError, BackendUnavailable, log
from sim.driver import Offer, SimDriver
from sim.geo import LatLng
from sim.motion import Route, geojson_line
from sim.names import driver_id, driver_name
from sim.noise import read_gps
from sim.roadgraph import RoadNetwork
from sim.scenario import ZONES, OrderSpec, Scenario

ZONE_ORDER = tuple(ZONES)
AI_TRIES = 6  # in lockstep, before the rule may choose instead of an AI that did not answer
AI_RETRY_S = 5.0


@dataclass
class OrderState:
    spec: OrderSpec
    pickup: LatLng               # snapped to a graph node
    dropoff: LatLng
    status: str = "future"       # future, waiting, assigned, delivered, failed, handed_over
    order_id: str | None = None
    driver_id: str | None = None
    distance_m: float | None = None
    decision: dict | None = None  # who chose the driver, and what there was to choose from


class Simulation:
    def __init__(self, scenario: Scenario, net: RoadNetwork, backend: Backend, *, pace: bool = True,
                 keep_running: bool = False) -> None:
        self.sc = scenario
        self.net = net
        self.backend = backend
        self.pace = pace
        self.keep_running = keep_running  # no end: drive until somebody stops the simulator
        self.paused = False
        self.total_ticks = math.ceil(scenario.duration_min * 60 / scenario.speed)
        self.drivers: dict[str, SimDriver] = self._make_drivers()
        self.orders: list[OrderState] = [self._snap_order(o) for o in scenario.orders]
        self._by_id: dict[str, OrderState] = {}
        self._tasks: set[asyncio.Task] = set()
        self._dispatching = False
        # For the scale test. A tick has 1000 ms. move_ms is this program's own work; tick_ms also holds the
        # waiting for a backend that reads too slowly.
        self.points_sent = 0
        self.offers_expired = 0
        self.move_ms: deque[float] = deque(maxlen=5000)
        self.tick_ms: deque[float] = deque(maxlen=5000)

    # --- setup ------------------------------------------------------------------------------

    def _make_drivers(self) -> dict[str, SimDriver]:
        sc, setup_rng = self.sc, random.Random(f"{self.sc.seed}:setup")
        zone_nodes = [self.net.nodes_in(ZONES[z]) or self.net.node_ids for z in ZONE_ORDER]
        drivers = {}
        for i in range(sc.driver_count):
            if sc.driver_starts is not None:
                did, loc = sc.driver_starts[i]
                node = self.net.nearest_node(loc)
            else:
                did = driver_id(i + 1)
                node = setup_rng.choice(zone_nodes[i % len(zone_nodes)])  # spread over the four zones
            drivers[did] = SimDriver(did, driver_name(setup_rng), node, self.net,
                                     random.Random(f"{sc.seed}:driver:{did}"), sc.idle)
        return dict(sorted(drivers.items()))

    def _snap_order(self, spec: OrderSpec) -> OrderState:
        return OrderState(spec, self._snap(spec.pickup), self._snap(spec.dropoff))

    def _snap(self, p: LatLng) -> LatLng:
        return self.net.coords[self.net.nearest_node(p)]

    def reset_body(self) -> dict:
        return {
            "scenario": self.sc.name, "seed": self.sc.seed, "start": self.sc.start.isoformat(), "speed": _plain(self.sc.speed),
            "drivers": [{"id": d.id, "name": d.name, "lat": round(d.point[0], 6), "lng": round(d.point[1], 6)}
                        for d in self.drivers.values()],
        }

    # --- running ----------------------------------------------------------------------------

    def pause(self) -> None:
        self.paused = True

    def resume(self) -> None:
        self.paused = False

    async def run(self) -> dict:
        await self.backend.start(self.reset_body())
        next_at = time.monotonic()
        ticks_run = 0
        try:
            for tick in itertools.count() if self.keep_running else range(self.total_ticks):
                await self._hold_while_paused(tick)
                started = time.monotonic()
                await self.step(tick)
                self.tick_ms.append((time.monotonic() - started) * 1000)
                ticks_run = tick + 1
                if self._all_orders_resolved():
                    break
                next_at = max(next_at + 1.0, time.monotonic()) if self.pace else next_at
                # Without pacing (dry run, tests) sleep(0) still lets background calls run between ticks.
                await asyncio.sleep(max(0.0, next_at - time.monotonic()) if self.pace else 0)
            await self._finish_tasks()
        finally:
            await self.backend.stop()
        return self.summary(ticks_run)

    async def _hold_while_paused(self, tick: int) -> None:
        while self.paused:
            await self._send_clock(tick, paused=True)
            await asyncio.sleep(1.0 if self.pace else 0.0)

    async def step(self, tick: int) -> None:
        self.backend.set_tick(tick)
        now_s = tick * self.sc.speed
        sim_ts = self._iso(now_s)
        self.apply_messages(self.backend.poll_messages(), now_s)
        if self.sc.lockstep:
            await self._send_clock(tick, paused=True)  # a slow backend call never costs simulated time
            # The socket is read in order: when this clock is saved, the GPS of the last tick is saved too.
            await self.backend.wait_for_clock(sim_ts)
        await self._create_due_orders(now_s)
        await self._dispatch_orders(now_s)
        await self._answer_due_offers(now_s, sim_ts)
        started = time.monotonic()
        points = await self._move_drivers(tick, sim_ts)
        self.move_ms.append((time.monotonic() - started) * 1000)
        await self._finish_tasks_if_lockstep()
        await self._send_clock(tick, paused=False)
        if points:
            self.points_sent += len(points)
            await self.backend.send_ws({"type": "gps_batch", "sim_ts": sim_ts, "sent_at": 0, "points": points})

    def _iso(self, now_s: float) -> str:
        return (self.sc.start + timedelta(seconds=now_s)).isoformat()

    async def _send_clock(self, tick: int, *, paused: bool) -> None:
        await self.backend.send_ws({
            "type": "clock", "sim_now": self._iso(tick * self.sc.speed), "speed": _plain(self.sc.speed),
            "paused": paused, "scenario": self.sc.name, "seed": self.sc.seed,
        })

    async def _act(self, coro) -> None:
        """Run a backend call now (lockstep: so the next tick waits for it) or in the background."""
        if self.sc.lockstep:
            await self._guarded(coro)
            return
        task = asyncio.create_task(self._guarded(coro))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _guarded(self, coro) -> None:
        try:
            await coro
        except BackendUnavailable as exc:
            log(f"Backend not reachable ({exc}); skipped one call.")
        except BackendError as exc:
            log(f"Backend refused a call: {exc}")

    async def _finish_tasks(self) -> None:
        while self._tasks:
            await asyncio.gather(*list(self._tasks))

    async def _finish_tasks_if_lockstep(self) -> None:
        if self.sc.lockstep:
            await self._finish_tasks()

    # --- messages from the server ------------------------------------------------------------

    def apply_messages(self, messages: list[dict], now_s: float) -> None:
        handlers = {"control": self._on_control, "offer": self._on_offer, "offer_closed": self._on_offer_closed}
        for msg in messages:
            if handler := handlers.get(msg.get("type")):
                handler(msg, now_s)

    def _on_control(self, msg: dict, now_s: float) -> None:
        driver = self.drivers.get(msg.get("driver_id", ""))
        if driver is None:
            return
        if msg.get("controller") == "human":
            self._hand_over_orders(driver)
            driver.hand_to_human()
        elif msg.get("controller") == "sim" and driver.human:
            loc = msg["loc"]
            driver.resume_from((float(loc["lat"]), float(loc["lng"])))

    def _hand_over_orders(self, driver: SimDriver) -> None:
        held = {o.order_id for o in (driver.offer, driver.job) if o is not None}
        for state in self.orders:
            if state.order_id in held:
                state.status = "handed_over"

    def _on_offer(self, msg: dict, now_s: float) -> None:
        driver = self.drivers.get(msg.get("driver_id", ""))
        if driver is None:
            return
        pickup = (float(msg["pickup"]["lat"]), float(msg["pickup"]["lng"]))
        dropoff = (float(msg["dropoff"]["lat"]), float(msg["dropoff"]["lng"]))
        if driver.receive_offer(msg["order_id"], pickup, dropoff, now_s, self.sc.behaviour):
            if state := self._by_id.get(msg["order_id"]):
                state.status, state.driver_id = "assigned", driver.id

    def _on_offer_closed(self, msg: dict, now_s: float) -> None:
        driver = self.drivers.get(msg.get("driver_id", ""))
        order_id = msg.get("order_id")
        if driver is not None and driver.offer is not None and driver.offer.order_id == order_id:
            driver.drop_offer()
        self.offers_expired += msg.get("result") == "expired"
        if state := self._by_id.get(order_id):
            if state.status == "assigned":
                state.status = "waiting" if msg.get("result") == "expired" else "failed"

    # --- orders -----------------------------------------------------------------------------

    async def _create_due_orders(self, now_s: float) -> None:
        for state in self.orders:
            if state.status == "future" and state.spec.at_min * 60 <= now_s:
                await self._create_order(state)

    async def _create_order(self, state: OrderState) -> None:
        spec = state.spec
        body = {
            "pickup": _latlng(state.pickup), "dropoff": _latlng(state.dropoff),
            "deadline": self.sc.sim_time(spec.deadline_min).isoformat(),
            "scenario_ref": spec.ref,
        }
        try:
            order = await self.backend.create_order(body)
        except BackendUnavailable as exc:
            log(f"Order {spec.ref} not created yet ({exc}); will retry next tick.")
            return
        except BackendError as exc:
            log(f"Order {spec.ref} refused: {exc}")
            state.status = "failed"
            return
        state.order_id, state.status = order["id"], "waiting"
        self._by_id[state.order_id] = state

    def _oldest_waiting(self) -> OrderState | None:
        # sorted() is stable, so orders created at the same minute keep their file order.
        return next((s for s in sorted(self.orders, key=lambda s: s.spec.at_min) if s.status == "waiting"), None)

    async def _dispatch_orders(self, now_s: float) -> None:
        if self.sc.dispatch == "none":
            return
        if self.sc.lockstep:
            await self._dispatch_round(now_s)
        elif not self._dispatching:
            self._dispatching = True
            await self._act(self._dispatch_round_then_unlock(now_s))

    async def _dispatch_round_then_unlock(self, now_s: float) -> None:
        try:
            await self._dispatch_round(now_s)
        finally:
            self._dispatching = False

    async def _dispatch_round(self, now_s: float) -> None:
        """CONTRACTS.md §6.1: oldest waiting order first, rank 1 gets the order."""
        mode = self.sc.dispatch
        while (state := self._oldest_waiting()) is not None and any(d.is_free for d in self.drivers.values()):
            try:
                free = sum(d.is_free for d in self.drivers.values())
                reply = await self._ask_for_drivers(state.order_id, mode)
                if not reply.get("suggestions"):
                    return
                nearest = reply if mode == "rule" else await self.backend.suggestions(state.order_id, "rule")
                chosen = reply["suggestions"][0]["driver_id"]
                await self.backend.assign(state.order_id, chosen, mode)
            except BackendUnavailable as exc:
                log(f"Dispatch paused ({exc}).")
                return
            except BackendError as exc:
                log(f"Dispatch of {state.spec.ref} did not go through, will retry: {exc}")
                return
            state.status, state.driver_id = "assigned", chosen
            state.decision = _decision(reply, nearest, free)
            # The same offer also arrives on the socket; receive_offer ignores the second copy.
            self._on_offer({"order_id": state.order_id, "driver_id": chosen, "pickup": _latlng(state.pickup),
                            "dropoff": _latlng(state.dropoff)}, now_s)
            if self.sc.lockstep:
                # An offer lives 30 real seconds, also while the clock is paused. Waiting for the AI to rank the next
                # order would let it run out, and only in the AI run. So the driver answers at once in both runs.
                await self._answer_due_offers(math.inf, self._iso(now_s))
                if state.status == "waiting":
                    return  # rejected: try again on the next tick, or this loop could ask the same driver for ever

    async def _ask_for_drivers(self, order_id: str, mode: str) -> dict:
        """In the comparison one slow minute of the AI service must not turn into a choice of the rule."""
        for _ in range(AI_TRIES - 1 if self.sc.lockstep else 0):
            reply = await self.backend.suggestions(order_id, mode)
            if reply.get("source") != "rule_fallback":
                return reply
            log(f"The AI did not answer for {order_id}. Asking again.")
            await asyncio.sleep(AI_RETRY_S)
        return await self.backend.suggestions(order_id, mode)

    # --- driver actions ----------------------------------------------------------------------

    async def _answer_due_offers(self, now_s: float, sim_ts: str) -> None:
        for driver in self.drivers.values():
            offer = driver.offer_due(now_s)
            if offer is not None:
                offer.respond_at_s = None  # one answer only, even while the call is in flight
                await self._act(self._answer_offer(driver, offer, sim_ts))

    async def _answer_offer(self, driver: SimDriver, offer: Offer, sim_ts: str) -> None:
        action = "reject" if offer.reject else "accept"
        try:
            await self._order_step(offer.order_id, action, {"driver_id": driver.id, "sim_ts": sim_ts})
        except (BackendError, BackendUnavailable) as exc:
            if _reply_was_lost(exc):
                offer.respond_at_s = 0.0  # the server may have saved the answer, so ask again on the next tick
                raise
            self._offer_ended(driver, offer, back_to_waiting=True)
            raise
        if driver.offer is not offer:
            return  # taken over or closed while the call was in flight
        if action == "reject":
            self._offer_ended(driver, offer, back_to_waiting=True)
            return
        await self._announce_route(driver, driver.begin_job(), "to_pickup")

    def _offer_ended(self, driver: SimDriver, offer: Offer, *, back_to_waiting: bool) -> None:
        if driver.offer is offer:
            driver.drop_offer()
        state = self._by_id.get(offer.order_id)
        if state is not None and state.status == "assigned" and back_to_waiting:
            state.status, state.driver_id = "waiting", None

    async def _on_arrival(self, driver: SimDriver, arrival: str, sim_ts: str) -> None:
        job = driver.job
        if job is None:
            return
        body = {"driver_id": driver.id, "sim_ts": sim_ts}
        try:
            if arrival == "pickup":
                await self._order_step(job.order_id, "pickup", body)
            else:
                await self._order_step(job.order_id, "deliver", {**body, "distance_m": job.distance_m})
        except (BackendError, BackendUnavailable) as exc:
            if _reply_was_lost(exc):
                driver.arrive_again()  # the order is still ours; giving up would leave the driver busy for ever
            else:
                self._abandon_job(driver, job.order_id)
            raise
        if driver.job is not job:
            return
        if arrival == "pickup":
            await self._announce_route(driver, driver.begin_dropoff(), "to_dropoff")
        else:
            self._delivered(driver, job.order_id, job.distance_m)

    async def _order_step(self, order_id: str, action: str, body: dict) -> None:
        """A step can be refused because it was saved the first time and only the reply was lost. That is fine."""
        try:
            await self.backend.order_action(order_id, action, body)
        except BackendError as refusal:
            if _reply_was_lost(refusal) or action == "reject":
                raise
            if not _is_done(await self.backend.get_driver(body["driver_id"]), order_id, action):
                raise refusal

    def _abandon_job(self, driver: SimDriver, order_id: str) -> None:
        if state := self._by_id.get(order_id):
            state.status = "failed"
        driver.finish_job()

    def _delivered(self, driver: SimDriver, order_id: str, distance_m: float) -> None:
        if state := self._by_id.get(order_id):
            state.status, state.distance_m = "delivered", distance_m
        driver.finish_job()

    async def _announce_route(self, driver: SimDriver, route: Route, purpose: str) -> None:
        if route.segments:
            await self.backend.send_ws({"type": "route", "driver_id": driver.id,
                                        "line": geojson_line(route.line()), "purpose": purpose})

    # --- movement and GPS --------------------------------------------------------------------

    async def _move_drivers(self, tick: int, sim_ts: str) -> list[dict]:
        seconds = 0.0 if tick == 0 else self.sc.speed
        points = []
        for driver in self.drivers.values():
            wander, arrival = driver.step(seconds)
            if wander is not None:
                await self._announce_route(driver, wander, "wander")
            if arrival is not None:
                await self._act(self._on_arrival(driver, arrival, sim_ts))
            if driver.sends_gps and (point := self._gps_point(driver)) is not None:
                points.append(point)
        return points

    def _gps_point(self, driver: SimDriver) -> dict | None:
        reading = read_gps(driver.rng, self.sc.noise, driver.point)
        if reading is None:
            return None
        lat, lng = reading.point
        return {"driver_id": driver.id, "lat": round(lat, 6), "lng": round(lng, 6),
                "accuracy_m": reading.accuracy_m, "speed_mps": round(driver.speed_mps, 1),
                "heading": int(driver.heading) % 360}

    # --- end of run --------------------------------------------------------------------------

    def _all_orders_resolved(self) -> bool:
        if self.sc.dispatch == "none" or self.keep_running:
            return False  # people are dispatching: the shift runs its full length (CONTRACTS.md §6.4)
        return bool(self.orders) and all(s.status in ("delivered", "failed", "handed_over") for s in self.orders)

    def summary(self, ticks_run: int) -> dict:
        delivered = [s for s in self.orders if s.status == "delivered"]
        return {
            "scenario": self.sc.name, "seed": self.sc.seed, "dispatch": self.sc.dispatch,
            "drivers": len(self.drivers), "ticks": ticks_run, "sim_end": self._iso(max(ticks_run - 1, 0) * self.sc.speed),
            "points_sent": self.points_sent, "move_ms_p95": _p95(self.move_ms), "tick_ms_p95": _p95(self.tick_ms),
            "offers_expired": self.offers_expired, "orders_total": len(self.orders), "orders_delivered": len(delivered),
            "orders_not_delivered": [{"ref": s.spec.ref, "status": s.status} for s in self.orders if s.status != "delivered"],
            "total_km": round(sum(s.distance_m or 0 for s in delivered) / 1000, 3),
            "delivered": [{"ref": s.spec.ref, "order_id": s.order_id, "driver_id": s.driver_id, "distance_m": s.distance_m}
                          for s in delivered],
            "decisions": [{"ref": s.spec.ref, "order_id": s.order_id, "driver_id": s.driver_id, **s.decision}
                          for s in self.orders if s.decision],
        }


def _p95(values: Iterable[float]) -> float:
    return round(ordered[int(len(ordered) * 0.95)], 1) if (ordered := sorted(values)) else 0.0


def _decision(reply: dict, nearest: dict, free_drivers: int) -> dict:
    """`nearest` is what the rule says at the same moment, so the two can be compared order by order."""
    ours, rules = reply["suggestions"][0], nearest["suggestions"][0]
    return {
        "source": reply.get("source"), "model": reply.get("model"), "free_drivers": free_drivers,
        "not_nearest": ours["driver_id"] != rules["driver_id"],
        "chosen": _short(ours), "nearest": _short(rules),
    }


def _short(suggestion: dict) -> dict:
    keep = ("driver_id", "eta_to_pickup_min", "distance_to_pickup_m", "deadline_slack_min", "reason")
    return {key: suggestion.get(key) for key in keep}


def _reply_was_lost(exc: BackendError | BackendUnavailable) -> bool:
    return isinstance(exc, BackendUnavailable) or exc.status >= 500


def _is_done(server_driver: dict, order_id: str, action: str) -> bool:
    order = server_driver["current_order"]
    if action == "deliver":
        return server_driver["status"] == "free"
    wanted = "assigned" if action == "accept" else "picked_up"
    return server_driver["status"] == "busy" and (order["id"], order["status"]) == (order_id, wanted)


def _plain(x: float) -> float | int:
    """10.0 -> 10, so the JSON reads like the contract."""
    return int(x) if float(x).is_integer() else x


def _latlng(p: LatLng) -> dict:
    return {"lat": round(p[0], 6), "lng": round(p[1], 6)}
