"""Small geometry helpers."""

import math

EARTH_RADIUS_M = 6_371_000.0


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Straight-line distance in metres between two points."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    half_dlat, half_dlng = (phi2 - phi1) / 2, math.radians(lng2 - lng1) / 2
    h = math.sin(half_dlat) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(half_dlng) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))
