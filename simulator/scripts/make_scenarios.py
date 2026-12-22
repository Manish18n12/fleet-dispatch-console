"""Write the three scenario files in scenarios/ from fixed seeds.

The orders are generated once and committed. Re-running this script gives the same files; do not
change the numbers below after looking at any run result (CONTRACTS.md §6.2, PLAN.md §3).

    python scripts/make_scenarios.py
"""
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sim.geo import haversine_m  # noqa: E402
from sim.roadgraph import Box, RoadNetwork  # noqa: E402

START = "2026-12-23T09:00:00+05:30"
NOISE = {"drop_rate": 0.02, "bad_reading_rate": 0.03, "bad_reading_m": [20, 80]}
TRIP_KM = (2.0, 8.0)  # straight-line pickup to dropoff
# Where pickups may be. Kept apart from the delivery zones, so changing a zone never changes the orders.
PICKUP_AREAS = (
    Box(south=13.08, north=13.15, west=80.22, east=80.30),
    Box(south=13.03, north=13.08, west=80.20, east=80.29),
    Box(south=12.97, north=13.03, west=80.19, east=80.27),
    Box(south=12.90, north=12.97, west=80.22, east=80.26),
)


def point(net: RoadNetwork, node: str) -> dict:
    lat, lng = net.coords[node]
    return {"lat": round(lat, 6), "lng": round(lng, 6)}


def make_orders(net: RoadNetwork, rng: random.Random, prefix: str, count: int, last_at_min: float,
                slack_min: float, slack_factor: float) -> list[dict]:
    """Pickups cycle through the four areas; deadline = created + slack + factor * driving time of the trip."""
    area_nodes = [net.nodes_in(area) for area in PICKUP_AREAS]
    at_mins = sorted(round(rng.uniform(1, last_at_min), 1) for _ in range(count))
    orders = []
    for i, at_min in enumerate(at_mins):
        pickup = rng.choice(area_nodes[i % len(area_nodes)])
        near = [n for n in net.node_ids
                if TRIP_KM[0] * 1000 <= haversine_m(net.coords[pickup], net.coords[n]) <= TRIP_KM[1] * 1000]
        dropoff = rng.choice(near)
        trip_min = net.travel_time_s(pickup, dropoff) / 60
        orders.append({
            "ref": f"{prefix}-{i + 1:02d}", "at_min": at_min,
            "pickup": point(net, pickup), "dropoff": point(net, dropoff),
            "deadline_min": round(at_min + slack_min + slack_factor * trip_min, 1),
        })
    return orders


def scenario(name: str, seed: int, **fields: object) -> dict:
    base = {"name": name, "seed": seed, "start": START}
    return {**base, **fields}


def write(name: str, data: dict) -> None:
    path = ROOT / "scenarios" / f"{name}.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {path} ({len(data.get('orders', []))} orders)")


def main() -> None:
    net = RoadNetwork.load()
    behaviour = {"auto_accept": True, "accept_delay_s": [2, 8], "reject_rate": 0.0}

    write("normal_shift", scenario(
        "normal_shift", 42, duration_min=120, speed=10,
        drivers={"count": 50, "start": "random_on_graph"}, noise=NOISE, driver_behaviour=behaviour,
        idle="wander", lockstep=False, dispatch="none",
        orders=make_orders(net, random.Random("normal_shift:orders"), "ns", 36, 110, slack_min=25, slack_factor=1.5)))

    write("compare_40_orders", scenario(
        "compare_40_orders", 42, duration_min=240, speed=10,
        drivers={"count": 10, "start": "random_on_graph"}, noise=NOISE, driver_behaviour=behaviour,
        idle="park", lockstep=True, dispatch="rule",
        orders=make_orders(net, random.Random("compare_40_orders:orders"), "c40", 40, 100, slack_min=12, slack_factor=1.3)))

    write("scale_test", scenario(
        "scale_test", 42, duration_min=60, speed=10,
        drivers={"count": 50, "start": "random_on_graph"}, noise=NOISE, driver_behaviour=behaviour,
        idle="wander", lockstep=False, dispatch="none", orders=[]))


if __name__ == "__main__":
    main()
