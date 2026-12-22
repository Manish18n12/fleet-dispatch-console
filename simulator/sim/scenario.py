"""Scenario files (CONTRACTS.md §6): loading, checking, and flag overrides."""
import json
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path

from sim.geo import LatLng
from sim.roadgraph import Box

# Same rectangles the backend seeds (backend/app/db/seed.py, which says why they look like this).
ZONES: dict[str, Box] = {
    "Z-NORTH": Box(south=13.08, north=13.155, west=80.185, east=80.305),
    "Z-CENTRAL": Box(south=13.03, north=13.08, west=80.185, east=80.305),
    "Z-SOUTH": Box(south=12.97, north=13.03, west=80.185, east=80.305),
    "Z-OMR": Box(south=12.895, north=12.97, west=80.185, east=80.305),
}
DISPATCH_MODES = ("none", "rule", "ai")
IDLE_MODES = ("wander", "park")


class ScenarioError(ValueError):
    pass


@dataclass(frozen=True)
class Noise:
    drop_rate: float = 0.0
    bad_reading_rate: float = 0.0
    bad_reading_m: tuple[float, float] = (20.0, 80.0)


@dataclass(frozen=True)
class Behaviour:
    auto_accept: bool = True
    accept_delay_s: tuple[float, float] = (2.0, 8.0)
    reject_rate: float = 0.0


@dataclass(frozen=True)
class OrderSpec:
    ref: str
    at_min: float
    pickup: LatLng
    dropoff: LatLng
    deadline_min: float


@dataclass(frozen=True)
class Scenario:
    name: str
    seed: int
    start: datetime
    duration_min: float
    speed: float
    driver_count: int
    driver_starts: tuple[tuple[str, LatLng], ...] | None  # None = random on the graph
    noise: Noise = field(default_factory=Noise)
    behaviour: Behaviour = field(default_factory=Behaviour)
    idle: str = "wander"
    lockstep: bool = False
    dispatch: str = "none"
    orders: tuple[OrderSpec, ...] = ()

    def sim_time(self, minutes: float) -> datetime:
        return self.start + timedelta(minutes=minutes)

    def with_overrides(self, *, drivers: int | None = None, speed: float | None = None, seed: int | None = None,
                       dispatch: str | None = None, duration_min: float | None = None) -> "Scenario":
        changes: dict = {}
        if drivers is not None:
            changes["driver_count"] = drivers
            if self.driver_starts is not None:
                if drivers > len(self.driver_starts):
                    raise ScenarioError(f"--drivers {drivers} is more than the {len(self.driver_starts)} listed in the file")
                changes["driver_starts"] = self.driver_starts[:drivers]
        if speed is not None:
            changes["speed"] = speed
        if seed is not None:
            changes["seed"] = seed
        if dispatch is not None:
            changes["dispatch"] = dispatch
        if duration_min is not None:
            changes["duration_min"] = duration_min
        return check(replace(self, **changes))


def _pair(value: object, what: str) -> tuple[float, float]:
    if not isinstance(value, (list, tuple)) or len(value) != 2 or value[0] > value[1]:
        raise ScenarioError(f"{what} must be [low, high]")
    return float(value[0]), float(value[1])


def _point(raw: dict, what: str) -> LatLng:
    try:
        return float(raw["lat"]), float(raw["lng"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ScenarioError(f"{what} needs lat and lng") from exc


def _driver_starts(raw: object) -> tuple[int, tuple[tuple[str, LatLng], ...] | None]:
    """`drivers` is {count, start} or a list; `start` may itself be the list of {id, lat, lng}."""
    listed = raw if isinstance(raw, list) else raw.get("start") if isinstance(raw, dict) else None
    if isinstance(listed, list):
        starts = tuple((str(d["id"]), _point(d, f"driver {d['id']}")) for d in listed)
        return len(starts), starts
    if isinstance(raw, dict) and raw.get("start", "random_on_graph") == "random_on_graph":
        return int(raw.get("count", 50)), None
    raise ScenarioError('drivers must be {"count": N, "start": "random_on_graph"} or a list of {id, lat, lng}')


def parse(data: dict) -> Scenario:
    try:
        count, starts = _driver_starts(data.get("drivers", {"count": 50}))
        noise_raw, beh_raw = data.get("noise", {}), data.get("driver_behaviour", {})
        scenario = Scenario(
            name=str(data["name"]), seed=int(data["seed"]), start=datetime.fromisoformat(data["start"]),
            duration_min=float(data["duration_min"]), speed=float(data["speed"]),
            driver_count=count, driver_starts=starts,
            noise=Noise(float(noise_raw.get("drop_rate", 0)), float(noise_raw.get("bad_reading_rate", 0)),
                        _pair(noise_raw.get("bad_reading_m", [20, 80]), "bad_reading_m")),
            behaviour=Behaviour(bool(beh_raw.get("auto_accept", True)),
                                _pair(beh_raw.get("accept_delay_s", [2, 8]), "accept_delay_s"),
                                float(beh_raw.get("reject_rate", 0))),
            idle=data.get("idle", "wander"), lockstep=bool(data.get("lockstep", False)),
            dispatch=data.get("dispatch", "none"),
            orders=tuple(OrderSpec(str(o["ref"]), float(o["at_min"]), _point(o["pickup"], f"{o['ref']} pickup"),
                                   _point(o["dropoff"], f"{o['ref']} dropoff"), float(o["deadline_min"]))
                         for o in data.get("orders", [])),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ScenarioError(f"bad scenario file: {exc!r}") from exc
    return check(scenario)


def check(s: Scenario) -> Scenario:
    problems = []
    if s.start.tzinfo is None:
        problems.append("start needs a time zone offset, like +05:30")
    if s.driver_count < 1:
        problems.append("at least one driver is needed")
    if s.speed <= 0:
        problems.append("speed must be above 0")
    if s.idle not in IDLE_MODES:
        problems.append(f"idle must be one of {IDLE_MODES}")
    if s.dispatch not in DISPATCH_MODES:
        problems.append(f"dispatch must be one of {DISPATCH_MODES}")
    for rate in (s.noise.drop_rate, s.noise.bad_reading_rate, s.behaviour.reject_rate):
        if not 0 <= rate <= 1:
            problems.append("rates must be between 0 and 1")
    problems += [f"order {o.ref}: deadline_min must be after at_min" for o in s.orders if o.deadline_min <= o.at_min]
    refs = [o.ref for o in s.orders]
    if len(refs) != len(set(refs)):
        problems.append("order refs must be unique")
    if problems:
        raise ScenarioError("; ".join(problems))
    return s


def load(path: Path) -> Scenario:
    try:
        return parse(json.loads(path.read_text(encoding="utf-8")))
    except OSError as exc:
        raise ScenarioError(f"cannot read scenario file {path}: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise ScenarioError(f"scenario file {path} is not valid JSON: {exc}") from exc
