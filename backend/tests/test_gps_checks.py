"""The GPS checks and what one batch does to the database (CONTRACTS.md section 4.1)."""

from datetime import datetime, timedelta
from uuid import uuid4

import asyncpg
import pytest

from app.db.seed import SIM_START
from app.schemas import ClockMessage, GpsBatch
from app.services.clock import StaleRun, read_run_id, save_clock
from app.services.gps import BatchResult, SimTsInFuture, save_batch
from app.services.views import DRIVERS_SQL

NORTH_OF_10_M = 0.00009  # degrees of latitude


async def driver(pool: asyncpg.Pool, driver_id: str = "D0001") -> asyncpg.Record:
    return next(r for r in await pool.fetch(DRIVERS_SQL) if r["id"] == driver_id)


def batch(points: list[object], at: datetime = SIM_START + timedelta(seconds=10)) -> GpsBatch:
    return GpsBatch(type="gps_batch", sim_ts=at, sent_at=1_766_400_000_000, points=points)


def point(lat: float, lng: float, driver_id: str = "D0001", accuracy_m: float = 5) -> dict[str, object]:
    return {"driver_id": driver_id, "lat": lat, "lng": lng, "accuracy_m": accuracy_m}


async def save(pool: asyncpg.Pool, message: GpsBatch) -> BatchResult:
    async with pool.acquire() as conn:
        return await save_batch(conn, message, await read_run_id(conn))


async def history(pool: asyncpg.Pool) -> list[asyncpg.Record]:
    return await pool.fetch("SELECT * FROM location_history ORDER BY id")


@pytest.mark.asyncio
async def test_a_good_point_moves_the_driver_and_is_kept_in_history(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    assert before["online"] is False
    result = await save(pool, batch([point(before["lat"] + NORTH_OF_10_M, before["lng"])]))

    after = await driver(pool)
    assert after["lat"] == pytest.approx(before["lat"] + NORTH_OF_10_M)
    assert after["last_sim_ts"] == SIM_START + timedelta(seconds=10)
    assert after["online"] is True
    assert [(m["id"], m["sent_at"], m["backlog"]) for m in result.moved] == [("D0001", 1_766_400_000_000, False)]
    assert [(h["driver_id"], h["low_accuracy"], h["source"]) for h in await history(pool)] == [("D0001", False, "sim")]


@pytest.mark.asyncio
@pytest.mark.parametrize(("metres", "accepted"), [(1450, True), (1550, False)])
async def test_jump_limit_is_150_metres_per_simulated_second(pool: asyncpg.Pool, metres: int, accepted: bool) -> None:
    """10 simulated seconds passed, so the limit is 1500 m."""
    before = await driver(pool)
    result = await save(pool, batch([point(before["lat"] + metres / 111_195, before["lng"])]))
    assert bool(result.moved) is accepted
    assert len(await history(pool)) == int(accepted)
    assert (await driver(pool))["online"] is accepted  # a refused point changes nothing


@pytest.mark.asyncio
async def test_low_accuracy_goes_to_history_but_does_not_move_the_driver(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    result = await save(pool, batch([point(before["lat"] + NORTH_OF_10_M, before["lng"], accuracy_m=51)]))
    after = await driver(pool)
    assert result.moved == [] and result.refused == []
    assert (after["lat"], after["last_sim_ts"]) == (before["lat"], before["last_sim_ts"])
    assert after["online"] is True
    assert [h["low_accuracy"] for h in await history(pool)] == [True]


@pytest.mark.asyncio
async def test_an_older_point_goes_to_history_only(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    late = batch([point(before["lat"] + NORTH_OF_10_M, before["lng"])], at=SIM_START - timedelta(seconds=30))
    result = await save(pool, late)
    assert result.moved == []
    assert (await driver(pool))["lat"] == before["lat"]
    assert len(await history(pool)) == 1


@pytest.mark.asyncio
async def test_bad_points_are_refused_alone_and_good_ones_kept(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    good = point(before["lat"], before["lng"])
    result = await save(pool, batch([
        good, "nonsense", {"driver_id": "D0002"}, point(91, 80, "D0002"), point(float("nan"), 80, "D0002"),
        point(13, 80, "D9999"), point(13, 80, "D٠٠٠١"), point(13, 80, "'; DROP TABLE drivers; --"),
    ]))
    assert [m["id"] for m in result.moved] == ["D0001"]
    assert len(result.refused) == 7
    assert len(await history(pool)) == 1


@pytest.mark.asyncio
async def test_simulator_points_for_a_taken_over_driver_are_ignored(pool: asyncpg.Pool) -> None:
    await pool.execute("UPDATE drivers SET controller = 'human' WHERE id = 'D0001'")
    before = await driver(pool)
    result = await save(pool, batch([point(before["lat"] + NORTH_OF_10_M, before["lng"])]))
    assert result.moved == [] and result.refused == []
    assert await history(pool) == []


@pytest.mark.asyncio
async def test_a_date_far_in_the_future_is_refused(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    with pytest.raises(SimTsInFuture):
        await save(pool, batch([point(before["lat"], before["lng"])], at=SIM_START + timedelta(days=1)))
    assert await history(pool) == []


@pytest.mark.asyncio
async def test_drivers_stay_online_during_a_long_pause(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    await save(pool, batch([point(before["lat"], before["lng"])]))
    paused = ClockMessage(type="clock", sim_now=SIM_START, speed=10, paused=True, scenario="t", seed=1)
    async with pool.acquire() as conn:
        run_id = await read_run_id(conn)
        await save_clock(conn, paused, run_id)
        # A minute goes by, then the simulator repeats "paused".
        await conn.execute("UPDATE drivers SET last_seen = last_seen - interval '1 minute'")
        await conn.execute("UPDATE sim_clock SET updated_at = updated_at - interval '1 minute'")
        await save_clock(conn, paused, run_id)
        assert (await driver(pool))["online"] is True
        await save_clock(conn, paused.model_copy(update={"paused": False}), run_id)
    assert (await driver(pool))["online"] is False


@pytest.mark.asyncio
async def test_nothing_from_an_older_run_is_saved(pool: asyncpg.Pool) -> None:
    before = await driver(pool)
    old_run = uuid4()
    late_clock = ClockMessage(
        type="clock", sim_now=SIM_START + timedelta(hours=6), speed=10, paused=False, scenario="old", seed=1
    )
    async with pool.acquire() as conn:
        with pytest.raises(StaleRun):
            await save_clock(conn, late_clock, old_run)
        with pytest.raises(StaleRun):
            await save_batch(conn, batch([point(before["lat"], before["lng"])]), old_run)
    assert await pool.fetchval("SELECT sim_now FROM sim_clock") == SIM_START
    assert await history(pool) == []
