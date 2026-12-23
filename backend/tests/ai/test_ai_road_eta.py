"""The one search for all drivers must give the same numbers as the code that sets the real ETA."""

import asyncio
import random

import networkx as nx
import pytest

from app.services.ai.road_eta import RoadSearch
from app.services.ai.suggestions import LatLng
from app.services.eta import trip_time
from app.services.roads import Roads


def places(count: int, seed: int) -> list[LatLng]:
    """Anywhere in the city: in the middle of roads, beside them and off them."""
    rng = random.Random(seed)
    return [LatLng(rng.uniform(12.95, 13.15), rng.uniform(80.18, 80.29)) for _ in range(count)]


def point(place: LatLng) -> dict[str, float]:
    return {"lat": place.lat, "lng": place.lng}


@pytest.mark.asyncio
@pytest.mark.parametrize("seed", range(4))
async def test_same_eta_as_assign_and_same_metres_as_the_road_path(roads: Roads, seed: int) -> None:
    pickup, dropoff, *drivers = places(27, seed)
    junction = roads.coords[list(roads.coords)[seed]]
    drivers.append(LatLng(*junction))  # exactly at a junction
    trips = await RoadSearch(roads)(drivers, pickup, dropoff)
    for driver, leg in zip(drivers, trips.to_pickup, strict=True):
        eta = await trip_time(roads, point(driver), point(pickup), point(dropoff))
        assert (leg.minutes + trips.delivery_min) * 60 == pytest.approx(eta.total_seconds(), abs=0.01)
        path = roads.path((driver.lat, driver.lng), (pickup.lat, pickup.lng))
        assert leg.metres == pytest.approx(path.distance_m, abs=0.01)


@pytest.mark.asyncio
async def test_a_driver_no_road_leads_from_is_none_and_the_others_stay() -> None:
    """One-way road A to B to C. From C nothing leads back."""
    full = Roads.load()
    start, middle = next((u, v) for u, v in full.graph.edges if full.graph.out_degree(v) > 1)
    end = next(v for v in full.graph.successors(middle) if v != start)
    graph = nx.DiGraph()
    for u, v in ((start, middle), (middle, end)):
        graph.add_edge(u, v, **full.graph[u][v])
    coords = {n: full.coords[n] for n in graph}
    small = Roads(graph, [d["edge"] for *_, d in graph.edges(data=True)], coords, 5.0)
    a, b, c = (LatLng(*coords[n]) for n in (start, middle, end))
    ahead, behind = (await RoadSearch(small)([a, c], b, c)).to_pickup
    assert ahead.minutes == pytest.approx(graph[start][middle]["edge"].seconds / 60) and behind is None
    assert (await RoadSearch(small)([a], c, a)).delivery_min is None


@pytest.mark.asyncio
async def test_the_event_loop_keeps_running_during_the_search(roads: Roads) -> None:
    pickup, dropoff, *drivers = places(12, 1)
    search = asyncio.create_task(RoadSearch(roads)(drivers, pickup, dropoff))
    turns = 0
    while not search.done():
        await asyncio.sleep(0.001)
        turns += 1
    assert turns > 1  # a search on the loop itself would allow one turn only
