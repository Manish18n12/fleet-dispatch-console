"""The speed table is read from data/road_speeds.json, the file the backend also reads."""

import json

from sim.roadgraph import DEFAULT_SPEEDS_PATH, SPEEDS


def test_speeds_come_from_the_shared_file() -> None:
    raw = json.loads(DEFAULT_SPEEDS_PATH.read_text(encoding="utf-8"))
    assert raw["unit"] == "km/h"
    for highway, kmh in raw["by_highway"].items():
        assert SPEEDS.kmh(highway) == kmh
    assert SPEEDS.kmh("['primary', 'secondary']") == raw["default"]
