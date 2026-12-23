"""The Chennai road graph: nearest road, its name, and driving time.

The simulator reads the same files (CONTRACTS.md section 6.3) and also takes the shortest path by length, so an ETA
made here matches when a simulated driver really arrives.
"""

import json
import math
import os
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import Any

import networkx as nx

from app.errors import Refused
from app.services.geo import haversine_m

REPO_GRAPH_PATH = Path(__file__).resolve().parents[3] / "simulator" / "data" / "chennai_graph.graphml"
MAX_NAME_DISTANCE_M = 500.0
AT_JUNCTION_M = 20.0      # GPS noise: this close means standing at the junction, free to take any road from it
FIRST_SEARCH_DEG = 0.005  # about 500 m; doubled until a road is found
MAX_SEARCH_DEG = 5.0
MAX_JUNCTION_DISTANCE_M = 5000.0  # a route from further away would mostly be a straight line over no road

LatLng = tuple[float, float]


class NoRoadNear(Exception):
    """The point is hundreds of kilometres from Chennai."""


@dataclass(frozen=True)
class Edge:
    """One road piece between two junctions, in its driving direction."""

    start: str
    end: str
    points: tuple[LatLng, ...]
    seconds: float
    name: str | None

    @cached_property
    def box(self) -> tuple[float, float, float, float]:
        lats, lngs = zip(*self.points, strict=True)
        return min(lats), max(lats), min(lngs), max(lngs)


@dataclass(frozen=True)
class NearestRoad:
    edge: Edge
    distance_m: float
    share: float  # how far along the road piece, from 0 to 1


@dataclass(frozen=True)
class RoadPath:
    points: tuple[LatLng, ...]  # at least two
    duration_s: float

    @property
    def distance_m(self) -> float:
        return sum(haversine_m(*a, *b) for a, b in zip(self.points, self.points[1:]))

    def line(self) -> dict[str, Any]:
        """GeoJSON, so longitude first."""
        return {"type": "LineString", "coordinates": [[lng, lat] for lat, lng in self.points]}

    def geojson(self) -> str:
        return json.dumps(self.line())


class Roads:
    def __init__(self, graph: nx.DiGraph, edges: list[Edge], coords: dict[str, LatLng], default_mps: float) -> None:
        self._default_mps = default_mps
        self._graph = graph
        self._edges = edges
        self._coords = coords

    @classmethod
    def load(cls, path: Path | None = None) -> "Roads":
        path = path or Path(os.environ.get("ROAD_GRAPH_PATH", REPO_GRAPH_PATH))
        raw = nx.read_graphml(path)
        speeds = json.loads(path.with_name("road_speeds.json").read_text(encoding="utf-8"))
        names = json.loads(path.with_name("road_names.json").read_text(encoding="utf-8"))
        coords = {n: (float(d["y"]), float(d["x"])) for n, d in raw.nodes(data=True)}
        graph = nx.DiGraph()
        for u, v, data in raw.edges(data=True):
            length = float(data["length"])
            if graph.has_edge(u, v) and graph[u][v]["length"] <= length:
                continue  # of two roads between the same junctions, drivers take the shorter one
            kmh = speeds["by_highway"].get(data["highway"], speeds["default"])
            name_no = names["edges"].get(f"{u} {v}")
            edge = Edge(u, v, _points(coords, u, v, data.get("geometry")), length / (kmh / 3.6),
                        None if name_no is None else names["names"][name_no])
            graph.add_edge(u, v, length=length, edge=edge)
        return cls(graph, [d["edge"] for _, _, d in graph.edges(data=True)], coords, speeds["default"] / 3.6)

    def nearest(self, point: LatLng, *, named: bool = False) -> NearestRoad:
        """The closest road piece. Looks only at roads whose box is near the point, in a growing area."""
        margin = FIRST_SEARCH_DEG
        while margin <= MAX_SEARCH_DEG:
            nearby = [e for e in self._edges if (e.name or not named) and _is_near(e.box, point, margin)]
            if nearby:
                best = min((_project(edge, point) for edge in nearby), key=lambda road: road.distance_m)
                # A road just outside the area could still be closer than one found in its corner.
                if best.distance_m <= margin * _metres_per_degree(point)[1]:
                    return best
            margin *= 2
        raise NoRoadNear

    def name_near(self, point: LatLng) -> str | None:
        road = self.nearest(point, named=True)
        return road.edge.name if road.distance_m <= MAX_NAME_DISTANCE_M else None

    def nearest_junction(self, point: LatLng) -> str:
        """Drivers stop at junctions, so this is where a pickup or dropoff really happens (as in the simulator)."""
        return min(self._coords, key=lambda n: (haversine_m(*point, *self._coords[n]), int(n)))

    def seconds_from(self, point: LatLng, junction: str) -> float:
        """Driving time from any point to a junction. On a two-way road the faster direction counts."""
        here = self.nearest_junction(point)
        if haversine_m(*point, *self._coords[here]) <= AT_JUNCTION_M:
            return self.seconds_between(here, junction)
        road = self.nearest(point)
        ahead, share = road.edge, road.share
        times = [(1 - share) * ahead.seconds + self.seconds_between(ahead.end, junction)]
        if self._graph.has_edge(ahead.end, ahead.start):
            back = self._graph[ahead.end][ahead.start]["edge"]
            times.append(share * back.seconds + self.seconds_between(ahead.start, junction))
        return min(times)

    def seconds_between(self, start: str, end: str) -> float:
        path = nx.shortest_path(self._graph, start, end, weight="length")
        return sum(self._graph[u][v]["edge"].seconds for u, v in zip(path, path[1:]))

    def path(self, start: LatLng, end: LatLng) -> RoadPath:
        """The road line between two places, with both places as its ends so a vehicle on it never jumps."""
        junctions = [self.nearest_junction(place) for place in (start, end)]
        for place, junction in zip((start, end), junctions, strict=True):
            if haversine_m(*place, *self._coords[junction]) > MAX_JUNCTION_DISTANCE_M:
                raise Refused(422, "not_near_a_road", "A place is more than 5 km from every road we know.")
        try:
            path = nx.shortest_path(self._graph, *junctions, weight="length")
        except nx.NetworkXNoPath:
            raise Refused(404, "no_path", "There is no road between these places.") from None
        edges = [self._graph[u][v]["edge"] for u, v in zip(path, path[1:])]
        points = [start, self._coords[junctions[0]], *(point for edge in edges for point in edge.points), end]
        off_road_m = sum(haversine_m(*place, *self._coords[j]) for place, j in zip((start, end), junctions))
        return RoadPath(
            tuple(p for i, p in enumerate(points) if i in (0, len(points) - 1) or p != points[i - 1]),
            sum(edge.seconds for edge in edges) + off_road_m / self._default_mps,
        )


def _points(coords: dict[str, LatLng], u: str, v: str, wkt: str | None) -> tuple[LatLng, ...]:
    """'LINESTRING (80.26 13.08, ...)' to (lat, lng) pairs; a road without a shape is a straight line."""
    if not wkt:
        return coords[u], coords[v]
    pairs = (pair.split() for pair in wkt[wkt.index("(") + 1 : wkt.rindex(")")].split(","))
    return tuple((float(lat), float(lng)) for lng, lat in pairs)


def _is_near(box: tuple[float, float, float, float], point: LatLng, margin: float) -> bool:
    south, north, west, east = box
    return south - margin <= point[0] <= north + margin and west - margin <= point[1] <= east + margin


def _metres_per_degree(point: LatLng) -> tuple[float, float]:
    """(latitude, longitude). Flat-earth maths is exact enough over a few hundred metres."""
    return 111_195.0, 111_195.0 * math.cos(math.radians(point[0]))


def _project(edge: Edge, point: LatLng) -> NearestRoad:
    """The closest spot on the road piece, and how far along the piece it is."""
    lat_m, lng_m = _metres_per_degree(point)
    line = [((lng - point[1]) * lng_m, (lat - point[0]) * lat_m) for lat, lng in edge.points]
    best_distance, best_at, walked = math.inf, 0.0, 0.0
    for (ax, ay), (bx, by) in zip(line, line[1:]):
        dx, dy = bx - ax, by - ay
        length = math.hypot(dx, dy)
        along = 0.0 if length == 0 else min(1.0, max(0.0, -(ax * dx + ay * dy) / length**2))
        distance = math.hypot(ax + along * dx, ay + along * dy)
        if distance < best_distance:
            best_distance, best_at = distance, walked + along * length
        walked += length
    return NearestRoad(edge, best_distance, best_at / walked if walked else 0.0)
