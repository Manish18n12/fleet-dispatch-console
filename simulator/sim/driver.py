"""One simulated driver: where it is, what it is doing, and how it moves."""
import random
from dataclasses import dataclass, field
from enum import Enum

from sim.geo import LatLng, haversine_m
from sim.motion import Cursor, Route, Segment
from sim.roadgraph import RoadNetwork
from sim.scenario import Behaviour


class Phase(Enum):
    IDLE = "idle"
    OFFERED = "offered"          # waiting for our accept/reject time
    TO_PICKUP = "to_pickup"
    AT_PICKUP = "at_pickup"      # arrived, waiting for the backend to accept the pickup
    TO_DROPOFF = "to_dropoff"
    AT_DROPOFF = "at_dropoff"    # arrived, waiting for the backend to accept the delivery


@dataclass
class Offer:
    order_id: str
    pickup_node: str
    dropoff_node: str
    respond_at_s: float | None   # sim seconds since start; None = never answer (auto_accept off)
    reject: bool


@dataclass
class Job:
    order_id: str
    pickup_node: str
    dropoff_node: str
    legs_m: list[float] = field(default_factory=list)

    @property
    def distance_m(self) -> float:
        return round(sum(self.legs_m), 1)


class SimDriver:
    def __init__(self, driver_id: str, name: str, node: str, net: RoadNetwork, rng: random.Random, idle: str) -> None:
        self.id = driver_id
        self.name = name
        self.net = net
        self.rng = rng
        self.idle = idle
        self.phase = Phase.IDLE
        self.human = False
        self.offer: Offer | None = None
        self.job: Job | None = None
        self.cursor: Cursor | None = None
        self.point: LatLng = net.coords[node]
        self.heading = 0.0
        self.speed_mps = 0.0
        self.node: str | None = node      # None while between nodes

    # --- state seen by the engine ---------------------------------------------------------

    @property
    def is_free(self) -> bool:
        return not self.human and self.phase is Phase.IDLE

    @property
    def sends_gps(self) -> bool:
        return not self.human

    # --- movement ---------------------------------------------------------------------------

    def step(self, seconds: float) -> tuple[Route | None, str | None]:
        """Move for `seconds` of simulated time.

        Returns (new wander route or None, arrival or None); arrival is "pickup" or "dropoff".
        """
        if self.human:
            return None, None
        wander_route = self._wander_if_needed()
        self._advance(seconds)
        return wander_route, self._arrival()

    def _wander_if_needed(self) -> Route | None:
        resting = self.phase in (Phase.IDLE, Phase.OFFERED)
        if self.idle != "wander" or not resting or self.node is None:
            return None
        if self.cursor is not None and not self.cursor.finished:
            return None
        destination = self.rng.choice(self.net.node_ids)
        route = self.net.route(self.node, destination)
        if not route.segments:
            return None
        self.cursor = Cursor(route)
        return route

    def _advance(self, seconds: float) -> None:
        cur = self.cursor
        if cur is None:
            self.speed_mps = 0.0
            return
        cur.advance(seconds)
        self.point, self.heading = cur.position()
        self.speed_mps = cur.speed_mps
        if cur.finished:
            self.node = cur.route.end_node
            self.cursor = None
        else:
            self.node = None

    def _arrival(self) -> str | None:
        if self.cursor is not None or self.job is None:
            return None
        if self.phase is Phase.TO_PICKUP:
            self.phase = Phase.AT_PICKUP
            return "pickup"
        if self.phase is Phase.TO_DROPOFF:
            self.phase = Phase.AT_DROPOFF
            return "dropoff"
        return None

    def _route_to(self, target: str) -> Route:
        """Road route from where the driver is now, finishing the current edge first."""
        if self.cursor is not None:
            first, *_ = self.cursor.remaining().segments
            return Route((first, *self.net.route(first.end_node, target).segments))
        if self.node is None:
            raise RuntimeError("driver has neither a node nor a route")
        return self.net.route(self.node, target)

    def _start_leg(self, target: str) -> Route:
        route = self._route_to(target)
        if self.job is not None:
            self.job.legs_m.append(route.length_m)
        self.cursor = Cursor(route) if route.segments else None
        if self.cursor is None:
            self.node = target
        return route

    # --- offers and jobs --------------------------------------------------------------------

    def receive_offer(self, order_id: str, pickup: LatLng, dropoff: LatLng, now_s: float, beh: Behaviour) -> bool:
        """Returns False when the driver cannot take the offer (busy, or the same offer is already known)."""
        if self.human or self.phase is not Phase.IDLE:
            return False
        # Fixed draw order keeps the stream stable whether or not auto_accept is on.
        reject = self.rng.random() < beh.reject_rate
        delay = self.rng.uniform(*beh.accept_delay_s)
        self.offer = Offer(order_id, self.net.nearest_node(pickup), self.net.nearest_node(dropoff),
                           now_s + delay if beh.auto_accept else None, reject)
        self.phase = Phase.OFFERED
        return True

    def offer_due(self, now_s: float) -> Offer | None:
        o = self.offer
        if self.phase is Phase.OFFERED and o is not None and o.respond_at_s is not None and o.respond_at_s <= now_s:
            return o
        return None

    def drop_offer(self) -> None:
        self.offer = None
        if self.phase is Phase.OFFERED:
            self.phase = Phase.IDLE

    def begin_job(self) -> Route:
        """The offer was accepted: drive to the pickup. Returns the route to announce."""
        o = self.offer
        if o is None:
            raise RuntimeError("no offer to accept")
        self.job = Job(o.order_id, o.pickup_node, o.dropoff_node)
        self.offer = None
        self.phase = Phase.TO_PICKUP
        return self._start_leg(o.pickup_node)

    def begin_dropoff(self) -> Route:
        if self.job is None:
            raise RuntimeError("no job")
        self.phase = Phase.TO_DROPOFF
        return self._start_leg(self.job.dropoff_node)

    def arrive_again(self) -> None:
        """The backend did not hear that we arrived: stay here and report it once more on the next tick."""
        if self.phase is Phase.AT_PICKUP:
            self.phase = Phase.TO_PICKUP
        elif self.phase is Phase.AT_DROPOFF:
            self.phase = Phase.TO_DROPOFF

    def finish_job(self) -> None:
        self.job = None
        self.phase = Phase.IDLE

    # --- taken over by a human --------------------------------------------------------------

    def hand_to_human(self) -> None:
        """The browser tab now owns this driver's GPS and orders; forget ours."""
        self.human = True
        self.offer = None
        self.job = None
        self.cursor = None
        self.phase = Phase.IDLE
        self.speed_mps = 0.0

    def resume_from(self, loc: LatLng) -> None:
        """Back under the simulator: continue from the tab's last position (CONTRACTS.md §4.1)."""
        self.human = False
        self.phase = Phase.IDLE
        nearest = self.net.nearest_node(loc)
        self.point = loc
        self.node = None
        hop = Segment((loc, self.net.coords[nearest]), self._hop_length(loc, nearest), 5.5, nearest)
        self.cursor = Cursor(Route((hop,)))

    def _hop_length(self, loc: LatLng, node: str) -> float:
        return max(haversine_m(loc, self.net.coords[node]), 1.0)
