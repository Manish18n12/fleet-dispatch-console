import asyncio
import io
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sim.dryrun import DryRunBackend  # noqa: E402
from sim.engine import Simulation  # noqa: E402
from sim.roadgraph import RoadNetwork  # noqa: E402
from sim.scenario import Scenario, parse  # noqa: E402


@pytest.fixture(scope="session")
def net() -> RoadNetwork:
    return RoadNetwork.load()


def scenario_dict(**overrides) -> dict:
    base = {
        "name": "test", "seed": 7, "start": "2026-12-23T09:00:00+05:30", "duration_min": 3, "speed": 10,
        "drivers": {"count": 6, "start": "random_on_graph"},
        "noise": {"drop_rate": 0.1, "bad_reading_rate": 0.1, "bad_reading_m": [20, 80]},
        "driver_behaviour": {"auto_accept": True, "accept_delay_s": [2, 8], "reject_rate": 0.0},
        "idle": "wander", "lockstep": False, "dispatch": "none", "orders": [],
    }
    return {**base, **overrides}


def make_scenario(**overrides) -> Scenario:
    return parse(scenario_dict(**overrides))


def new_sim(net: RoadNetwork, scenario: Scenario) -> tuple[Simulation, io.StringIO]:
    out = io.StringIO()
    return Simulation(scenario, net, DryRunBackend(net, out), pace=False), out


def run_dry(net: RoadNetwork, scenario: Scenario) -> list[dict]:
    sim, out = new_sim(net, scenario)
    asyncio.run(sim.run())
    return lines(out)


def lines(out: io.StringIO) -> list[dict]:
    return [json.loads(line) for line in out.getvalue().splitlines()]


def gps_batches(all_lines: list[dict]) -> list[dict]:
    return [m["msg"] for m in all_lines if m["channel"] == "ws" and m["msg"]["type"] == "gps_batch"]
