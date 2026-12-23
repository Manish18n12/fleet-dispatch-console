"""Driving time for a trip (CONTRACTS.md section 1.3). It runs in a thread, so the live feed never waits for it."""

import asyncio
from collections.abc import Mapping
from datetime import timedelta

from app.services.roads import Roads

Point = Mapping[str, float]  # {"lat": ..., "lng": ...}, as in the JSON


async def trip_time(roads: Roads, start: Point, *stops: Point) -> timedelta:
    """From `start` along every stop in order."""
    return await asyncio.to_thread(_trip, roads, start, stops)


def _trip(roads: Roads, start: Point, stops: tuple[Point, ...]) -> timedelta:
    junctions = [roads.nearest_junction((stop["lat"], stop["lng"])) for stop in stops]
    seconds = roads.seconds_from((start["lat"], start["lng"]), junctions[0])
    seconds += sum(roads.seconds_between(a, b) for a, b in zip(junctions, junctions[1:]))
    return timedelta(seconds=seconds)
