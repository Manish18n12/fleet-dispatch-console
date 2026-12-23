"""Real road times for the suggestions, equal to the ETA the order gets when it is assigned (services/eta.py)."""

import asyncio

import networkx as nx

from app.services.ai.suggestions import LatLng, RoadLeg, RoadTrips
from app.services.geo import haversine_m
from app.services.roads import AT_JUNCTION_M, NoRoadNear, RoadPath, Roads

NextJunction = dict[str, list[str]]  # for every junction: where to drive next to reach the pickup


class RoadSearch:
    """All drivers go to the same pickup, so one search from the pickup backwards replaces one search per driver.

    It reads the graph inside Roads, because only the graph knows which way each road may be driven.
    """

    def __init__(self, roads: Roads) -> None:
        self._roads = roads
        self._graph = roads.graph

    async def __call__(self, drivers: list[LatLng], pickup: LatLng, dropoff: LatLng) -> RoadTrips:
        """In a thread: this is about 0.1 s of pure computing, and the live feed must not wait for it."""
        return await asyncio.to_thread(self._measure, drivers, pickup, dropoff)

    def _measure(self, drivers: list[LatLng], pickup: LatLng, dropoff: LatLng) -> RoadTrips:
        goal = self._roads.nearest_junction((pickup.lat, pickup.lng))
        onward, _ = nx.dijkstra_predecessor_and_distance(self._graph.reverse(copy=False), goal, weight="length")
        end = self._roads.nearest_junction((dropoff.lat, dropoff.lng))
        try:
            delivery_min = self._roads.seconds_between(goal, end) / 60
        except nx.NetworkXNoPath:
            delivery_min = None
        return RoadTrips(delivery_min, [self._leg(driver, pickup, onward) for driver in drivers])

    def _leg(self, driver: LatLng, pickup: LatLng, onward: NextJunction) -> RoadLeg | None:
        try:
            place = (driver.lat, driver.lng)
            here = self._roads.nearest_junction(place)
            points = [place, self._roads.coords[here]]  # as in Roads.path, so the metres are the same
            for start, end in _steps(here, onward):
                points += self._graph[start][end]["edge"].points
            metres = RoadPath((*points, (pickup.lat, pickup.lng)), 0).distance_m
            return RoadLeg(self._seconds(place, here, onward) / 60, metres)
        except (NoRoadNear, KeyError):  # far outside the city, or no road leads from here to the pickup
            return None

    def _seconds(self, place: tuple[float, float], here: str, onward: NextJunction) -> float:
        """The same rule as Roads.seconds_from: in the middle of a road, the faster direction counts."""
        if haversine_m(*place, *self._roads.coords[here]) <= AT_JUNCTION_M:
            return self._seconds_on(here, onward)
        road = self._roads.nearest(place)
        ahead = road.edge
        times = [(1 - road.share) * ahead.seconds + self._seconds_on(ahead.end, onward)]
        if self._graph.has_edge(ahead.end, ahead.start):
            back = self._graph[ahead.end][ahead.start]["edge"]
            times.append(road.share * back.seconds + self._seconds_on(ahead.start, onward))
        return min(times)

    def _seconds_on(self, junction: str, onward: NextJunction) -> float:
        return sum(self._graph[start][end]["edge"].seconds for start, end in _steps(junction, onward))


def _steps(junction: str, onward: NextJunction) -> list[tuple[str, str]]:
    """The road pieces from this junction to the pickup. KeyError when the search never reached the junction."""
    steps = []
    while following := onward[junction]:
        steps.append((junction, following[0]))
        junction = following[0]
    return steps
