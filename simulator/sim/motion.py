"""Moving along a road route.

A Route is a list of Segments, one per graph edge. A Segment keeps the graph's own `length`
(so route lengths match the backend, CONTRACTS.md §6.2) and maps distance travelled onto the
edge's drawn polyline.
"""
from bisect import bisect_right
from dataclasses import dataclass, field

from sim.geo import LatLng, bearing_deg, haversine_m, lerp_point


@dataclass(frozen=True)
class Segment:
    pts: tuple[LatLng, ...]
    length_m: float
    speed_mps: float
    end_node: str
    _cum: tuple[float, ...] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        total, cum = 0.0, [0.0]
        for a, b in zip(self.pts, self.pts[1:]):
            total += haversine_m(a, b)
            cum.append(total)
        # Fractions along the drawn line, so graph length and polyline length may differ a little.
        fractions = tuple(c / total for c in cum) if total > 0 else tuple(0.0 for _ in cum)
        object.__setattr__(self, "_cum", fractions)

    def locate(self, offset_m: float) -> tuple[LatLng, float]:
        """Point and heading after offset_m metres along this segment."""
        if len(self.pts) < 2 or self.length_m <= 0 or self._cum[-1] == 0:
            return self.pts[-1], 0.0
        frac = min(max(offset_m / self.length_m, 0.0), 1.0)
        i = min(max(bisect_right(self._cum, frac) - 1, 0), len(self.pts) - 2)
        span = self._cum[i + 1] - self._cum[i]
        t = (frac - self._cum[i]) / span if span > 0 else 0.0
        return lerp_point(self.pts[i], self.pts[i + 1], t), bearing_deg(self.pts[i], self.pts[i + 1])

    def tail(self, offset_m: float) -> "Segment":
        """What is left of this segment after offset_m metres."""
        point, _ = self.locate(offset_m)
        frac = min(max(offset_m / self.length_m, 0.0), 1.0) if self.length_m > 0 else 1.0
        rest = tuple(p for p, c in zip(self.pts, self._cum) if c > frac)
        return Segment((point, *rest), max(self.length_m - offset_m, 0.0), self.speed_mps, self.end_node)


@dataclass(frozen=True)
class Route:
    segments: tuple[Segment, ...]

    @property
    def length_m(self) -> float:
        return sum(s.length_m for s in self.segments)

    @property
    def end_node(self) -> str | None:
        return self.segments[-1].end_node if self.segments else None

    def line(self) -> list[LatLng]:
        out: list[LatLng] = []
        for seg in self.segments:
            for p in seg.pts:
                if not out or out[-1] != p:
                    out.append(p)
        return out


def geojson_line(points: list[LatLng]) -> dict:
    """GeoJSON wants [lng, lat] (CONTRACTS.md §0)."""
    return {"type": "LineString", "coordinates": [[round(lng, 6), round(lat, 6)] for lat, lng in points]}


class Cursor:
    """A position on a route that moves forward in simulated seconds."""

    def __init__(self, route: Route) -> None:
        self.route = route
        self.index = 0
        self.offset_m = 0.0
        self._skip_empty()

    def _skip_empty(self) -> None:
        segs = self.route.segments
        while self.index < len(segs) and segs[self.index].length_m <= 0:
            self.index += 1

    @property
    def finished(self) -> bool:
        return self.index >= len(self.route.segments)

    @property
    def speed_mps(self) -> float:
        return 0.0 if self.finished else self.route.segments[self.index].speed_mps

    def advance(self, seconds: float) -> None:
        segs = self.route.segments
        while seconds > 0 and not self.finished:
            seg = segs[self.index]
            to_end_s = (seg.length_m - self.offset_m) / seg.speed_mps
            if to_end_s <= seconds:
                seconds -= to_end_s
                self.index += 1
                self.offset_m = 0.0
                self._skip_empty()
            else:
                self.offset_m += seg.speed_mps * seconds
                seconds = 0

    def position(self) -> tuple[LatLng, float]:
        """Current point and heading. At the end of the route this is the last point."""
        segs = self.route.segments
        if self.finished:
            last = segs[-1]
            return last.pts[-1], last.locate(last.length_m)[1]
        return segs[self.index].locate(self.offset_m)

    def remaining(self) -> Route:
        """The route from the current point on (first segment cut to what is left)."""
        if self.finished:
            return Route(())
        segs = self.route.segments
        head = segs[self.index].tail(self.offset_m) if self.offset_m > 0 else segs[self.index]
        return Route((head, *segs[self.index + 1:]))
