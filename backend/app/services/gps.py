"""The GPS checks (CONTRACTS.md section 4.1) and saving one batch of points."""

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any
from uuid import UUID

import asyncpg
from pydantic import ValidationError

from app.errors import Refused
from app.services.clock import StaleRun, read_run_id
from app.services.geo import haversine_m
from app.timeutil import iso
from app.schemas import GpsBatch, GpsItem, GpsPoint

MAX_SPEED_MPS = 150.0
MAX_GOOD_ACCURACY_M = 50.0


class SimTsInFuture(Refused):
    """The sender claims a time the simulated clock can't have reached yet."""

    def __init__(self) -> None:
        super().__init__(422, "bad_sim_ts", "sim_ts is far ahead of the simulated clock.")


class Verdict(Enum):
    MOVE = "move"                  # save it and move the driver
    HISTORY_ONLY = "history_only"  # save it, but the driver stays where it is
    REFUSE = "refuse"              # an impossible jump: don't save it


@dataclass
class DriverState:
    """What the checks need to know about a driver, updated as the batch is worked through."""

    id: str
    controller: str
    lat: float | None
    lng: float | None
    sim_ts: datetime | None
    moved: bool = False


@dataclass
class BatchResult:
    moved: list[dict[str, Any]] = field(default_factory=list)  # entries for the `locations` message
    refused: list[str] = field(default_factory=list)           # one short reason per refused point


def judge(driver: DriverState, point: GpsPoint, sim_ts: datetime) -> Verdict:
    """Decide what to do with one point, using simulated time only (never sent_at)."""
    if driver.sim_ts is not None and driver.lat is not None and driver.lng is not None:
        # At least 1 s, so two points with the same sim_ts don't divide by zero.
        seconds = max(1.0, abs((sim_ts - driver.sim_ts).total_seconds()))
        if haversine_m(driver.lat, driver.lng, point.lat, point.lng) / seconds > MAX_SPEED_MPS:
            return Verdict.REFUSE
        if sim_ts < driver.sim_ts:
            return Verdict.HISTORY_ONLY
    return Verdict.HISTORY_ONLY if point.accuracy_m > MAX_GOOD_ACCURACY_M else Verdict.MOVE


def parse_points(raw_points: Iterable[Any], result: BatchResult) -> list[GpsPoint]:
    """Check each point alone; bad ones are noted in the result and left out."""
    points = []
    for index, raw in enumerate(raw_points):
        try:
            points.append(GpsPoint.model_validate(raw))
        except ValidationError:
            result.refused.append(f"point {index}: not valid")
    return points


async def save_batch(conn: asyncpg.Connection, batch: GpsBatch, run_id: UUID) -> BatchResult:
    """Check and store one batch in one transaction. Returns who moved and what was refused."""
    result = BatchResult()
    points = parse_points(batch.points, result)
    async with conn.transaction():
        # Lock first: a reset waits for this lock, so the run can't change between this check and the save.
        drivers = await _lock_drivers(conn, [p.driver_id for p in points])
        if await read_run_id(conn) != run_id:
            raise StaleRun
        await check_not_in_future(conn, batch.sim_ts)
        kept: list[GpsPoint] = []
        for point in points:
            driver = drivers.get(point.driver_id)
            if driver is None:
                result.refused.append(f"{point.driver_id}: unknown driver")
            elif driver.controller == "human":
                continue  # the driver's own browser tab sends its GPS now
            else:
                _apply(driver, point, batch.sim_ts, kept, result)
        await _store(conn, kept, [d for d in drivers.values() if d.moved], batch.sim_ts)
    sent = {"sent_at": batch.sent_at, "backlog": False}
    result.moved = [{**_location(d, batch.sim_ts), **sent} for d in drivers.values() if d.moved]
    return result


async def save_device_point(
    conn: asyncpg.Connection, driver_id: str, item: GpsItem, sim_ts: datetime, seq: int
) -> dict[str, Any] | None:
    """One point from a taken-over driver's own tab, with the same checks. Returns the new place if the driver moved.

    A point that fails a check is dropped without an error: the driver can do nothing about it.
    """
    try:
        await check_not_in_future(conn, sim_ts)
    except SimTsInFuture:
        return None
    driver = (await _lock_drivers(conn, [driver_id]))[driver_id]
    point = GpsPoint(driver_id=driver_id, lat=item.lat, lng=item.lng, accuracy_m=item.accuracy_m)
    kept: list[GpsPoint] = []
    _apply(driver, point, sim_ts, kept, BatchResult())
    await _store(conn, kept, [driver] if driver.moved else [], sim_ts, seq)
    return _location(driver, sim_ts) if driver.moved else None


def _apply(
    driver: DriverState, point: GpsPoint, sim_ts: datetime, kept: list[GpsPoint], result: BatchResult
) -> None:
    verdict = judge(driver, point, sim_ts)
    if verdict is Verdict.REFUSE:
        result.refused.append(f"{driver.id}: impossible jump")
        return
    kept.append(point)
    if verdict is Verdict.MOVE:
        driver.lat, driver.lng, driver.sim_ts, driver.moved = point.lat, point.lng, sim_ts, True


async def check_not_in_future(conn: asyncpg.Connection, sim_ts: datetime) -> None:
    """Allow 60 s plus 5 real seconds' worth of simulated time ahead of where the clock should be now."""
    in_future = await conn.fetchval(
        "SELECT $1 > sim_now + make_interval(secs => 60 + 5 * speed"
        "   + CASE WHEN paused THEN 0 ELSE speed * extract(epoch FROM now() - updated_at) END)"
        " FROM sim_clock WHERE id = 1",
        sim_ts,
    )
    if in_future:
        raise SimTsInFuture


async def _lock_drivers(conn: asyncpg.Connection, ids: list[str]) -> dict[str, DriverState]:
    """Lock the rows lowest ID first (CONTRACTS.md section 0), so two transactions can't deadlock."""
    rows = await conn.fetch(
        "SELECT id, controller, ST_Y(last_loc::geometry) AS lat, ST_X(last_loc::geometry) AS lng,"
        " last_sim_ts AS sim_ts FROM drivers WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE",
        ids,
    )
    return {row["id"]: DriverState(**row) for row in rows}


async def _store(
    conn: asyncpg.Connection, kept: list[GpsPoint], moved: list[DriverState], sim_ts: datetime,
    device_seq: int | None = None,
) -> None:
    """One statement per table for the whole batch: 50 single inserts would be 50 round trips."""
    if not kept:
        return
    moved_ids = [d.id for d in moved]
    await conn.execute(
        "UPDATE drivers d SET last_loc = ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326)::geography,"
        " last_sim_ts = $4, last_seen = now()"
        " FROM unnest($1::text[], $2::float8[], $3::float8[]) AS p(id, lat, lng) WHERE d.id = p.id",
        moved_ids, [d.lat for d in moved], [d.lng for d in moved], sim_ts,
    )
    heard_only = sorted({p.driver_id for p in kept} - set(moved_ids))
    if heard_only:
        await conn.execute("UPDATE drivers SET last_seen = now() WHERE id = ANY($1::text[])", heard_only)
    await conn.execute(
        "INSERT INTO location_history (driver_id, sim_ts, loc, accuracy_m, low_accuracy, source, seq)"
        " SELECT p.id, $5, ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326)::geography, p.acc, p.acc > $6,"
        " CASE WHEN $7::bigint IS NULL THEN 'sim' ELSE 'device' END, $7"
        " FROM unnest($1::text[], $2::float8[], $3::float8[], $4::float8[]) AS p(id, lat, lng, acc)",
        [p.driver_id for p in kept], [p.lat for p in kept], [p.lng for p in kept], [p.accuracy_m for p in kept],
        sim_ts, MAX_GOOD_ACCURACY_M, device_seq,
    )


def _location(driver: DriverState, sim_ts: datetime) -> dict[str, Any]:
    return {"id": driver.id, "lat": driver.lat, "lng": driver.lng, "sim_ts": iso(sim_ts)}
