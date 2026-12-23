"""The saved Chennai road graph: loading, nearest node, shortest road routes.

Only networkx is needed here (not OSMnx), so the runtime image stays small.
Shortest path is by edge `length`, the same rule the backend uses (CONTRACTS.md §6.2).
"""
import json
import math
import os
import re
from dataclasses import dataclass
from pathlib import Path

import networkx as nx

from sim.geo import LatLng, haversine_m
from sim.motion import Route, Segment

DEFAULT_GRAPH_PATH = Path(__file__).resolve().parents[1] / "data" / "chennai_graph.graphml"
# One speed table for simulator and backend (CONTRACTS.md §6.3), so ETAs match real arrival times.
DEFAULT_SPEEDS_PATH = DEFAULT_GRAPH_PATH.with_name("road_speeds.json")


@dataclass(frozen=True)
class RoadSpeeds:
    by_highway: dict[str, float]
    default_kmh: float

    @classmethod
    def load(cls, path: Path = DEFAULT_SPEEDS_PATH) -> "RoadSpeeds":
        raw = json.loads(path.read_text(encoding="utf-8"))
        return cls(by_highway={k: float(v) for k, v in raw["by_highway"].items()}, default_kmh=float(raw["default"]))

    def kmh(self, highway: str) -> float:
        """A merged edge can carry several classes (e.g. "['primary', 'secondary']"): use the default."""
        return self.by_highway.get(highway, self.default_kmh)


SPEEDS = RoadSpeeds.load()
_WKT_PAIR = re.compile(r"(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)")


@dataclass(frozen=True)
class Box:
    south: float
    north: float
    west: float
    east: float

    def contains(self, p: LatLng) -> bool:
        return self.south <= p[0] < self.north and self.west <= p[1] <= self.east


CELL_DEG = 0.005
MIN_CELL_M = 540        # 0.005 degrees of longitude at Chennai's latitude, the narrower side
MAX_RING = 80           # about 40 km; beyond that fall back to a full scan


def _cell(p: LatLng) -> tuple[int, int]:
    return math.floor(p[0] / CELL_DEG), math.floor(p[1] / CELL_DEG)


class NoRoute(Exception):
    pass


def graph_path() -> Path:
    return Path(os.environ.get("ROAD_GRAPH_PATH", DEFAULT_GRAPH_PATH))


def parse_linestring(wkt: str) -> list[LatLng]:
    """'LINESTRING (lng lat, ...)' -> [(lat, lng), ...]"""
    return [(float(lat), float(lng)) for lng, lat in _WKT_PAIR.findall(wkt)]


def edge_points(coords: dict[str, LatLng], u: str, v: str, geometry: str | None) -> tuple[LatLng, ...]:
    straight = (coords[u], coords[v])
    if not geometry:
        return straight
    pts = parse_linestring(geometry)
    if len(pts) < 2:
        return straight
    # Pin the ends to the nodes so consecutive edges join exactly.
    return (coords[u], *pts[1:-1], coords[v])


class RoadNetwork:
    def __init__(self, raw: nx.MultiDiGraph) -> None:
        self.coords: dict[str, LatLng] = {n: (float(d["y"]), float(d["x"])) for n, d in raw.nodes(data=True)}
        self.node_ids: list[str] = sorted(self.coords, key=int)
        self._g = self._simplify(raw)
        self._grid = self._build_grid()
        self._reversed: nx.DiGraph | None = None

    def _build_grid(self) -> dict[tuple[int, int], list[str]]:
        grid: dict[tuple[int, int], list[str]] = {}
        for n in self.node_ids:
            grid.setdefault(_cell(self.coords[n]), []).append(n)
        return grid

    def _simplify(self, raw: nx.MultiDiGraph) -> nx.DiGraph:
        """Keep the shortest of any parallel edges, so path and length agree."""
        g = nx.DiGraph()
        g.add_nodes_from(self.node_ids)
        for u, v, d in raw.edges(data=True):
            length = float(d["length"])
            if g.has_edge(u, v) and g[u][v]["length"] <= length:
                continue
            kmh = SPEEDS.kmh(d.get("highway", ""))
            g.add_edge(u, v, length=length, speed_mps=kmh / 3.6, pts=edge_points(self.coords, u, v, d.get("geometry")))
        return g

    @classmethod
    def load(cls, path: Path | None = None) -> "RoadNetwork":
        return cls(nx.read_graphml(path or graph_path()))

    def nodes_in(self, box: Box) -> list[str]:
        return [n for n in self.node_ids if box.contains(self.coords[n])]

    def nearest_node(self, p: LatLng) -> str:
        """Closest graph node, searching grid cells ring by ring (a plain scan is too slow for many drivers)."""
        ci, cj = _cell(p)
        best: tuple[float, int, str] | None = None
        for ring in range(MAX_RING):
            for n in self._nodes_in_ring(ci, cj, ring):
                candidate = (haversine_m(p, self.coords[n]), int(n), n)
                if best is None or candidate < best:
                    best = candidate
            # Cells not yet searched are at least `ring` whole cells away.
            if best is not None and best[0] <= ring * MIN_CELL_M:
                return best[2]
        return best[2] if best else min(self.node_ids, key=lambda n: (haversine_m(p, self.coords[n]), int(n)))

    def _nodes_in_ring(self, ci: int, cj: int, ring: int) -> list[str]:
        if ring == 0:
            return self._grid.get((ci, cj), [])
        cells = [(ci + di, cj + dj) for di in range(-ring, ring + 1) for dj in range(-ring, ring + 1)
                 if max(abs(di), abs(dj)) == ring]
        return [n for cell in cells for n in self._grid.get(cell, [])]

    def route(self, source: str, target: str) -> Route:
        if source == target:
            return Route(())
        try:
            path = nx.shortest_path(self._g, source, target, weight="length")
        except nx.NetworkXNoPath as exc:
            raise NoRoute(f"no road from {source} to {target}") from exc
        segments = []
        for u, v in zip(path, path[1:]):
            edge = self._g[u][v]
            segments.append(Segment(edge["pts"], edge["length"], edge["speed_mps"], v))
        return Route(tuple(segments))

    def lengths_to(self, target: str) -> dict[str, float]:
        """Road length from every node to `target`, in one pass (used to rank many drivers at once)."""
        if self._reversed is None:
            self._reversed = self._g.reverse(copy=False)
        return nx.single_source_dijkstra_path_length(self._reversed, target, weight="length")

    def road_length_m(self, source: str, target: str) -> float:
        return self.route(source, target).length_m

    def travel_time_s(self, source: str, target: str) -> float:
        return sum(s.length_m / s.speed_mps for s in self.route(source, target).segments)
