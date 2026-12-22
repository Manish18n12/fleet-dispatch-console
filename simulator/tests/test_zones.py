"""The four delivery zones cover the road graph: every road point is in exactly one."""
import re
from pathlib import Path

from sim.roadgraph import RoadNetwork
from sim.scenario import ZONES

BACKEND_SEED = Path(__file__).resolve().parents[2] / "backend/app/db/seed.py"


def test_every_road_point_is_in_exactly_one_zone(net: RoadNetwork) -> None:
    points = set(net.coords.values())
    points |= {point for _, _, road in net._g.edges(data=True) for point in road["pts"]}
    assert len(points) > 10_000
    assert [p for p in points if sum(box.contains(p) for box in ZONES.values()) != 1] == []


def test_the_backend_seeds_the_same_zones() -> None:
    rows = re.findall(r'Zone\("(Z-\w+)", "[^"]+", ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+)\)', BACKEND_SEED.read_text("utf-8"))
    seeded = {zone_id: tuple(map(float, sides)) for zone_id, *sides in rows}
    assert seeded == {zone_id: (b.south, b.north, b.west, b.east) for zone_id, b in ZONES.items()}
