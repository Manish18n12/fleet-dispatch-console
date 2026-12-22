"""The simulated clock and the current run: the simulator owns them, the server keeps the latest value."""

from typing import Any
from uuid import UUID

import asyncpg

from app.schemas import ClockMessage
from app.timeutil import iso


class StaleRun(Exception):
    """The message belongs to a run that a newer reset has replaced."""


async def read_run_id(conn: asyncpg.Connection) -> UUID:
    return await conn.fetchval("SELECT run_id FROM sim_clock WHERE id = 1")


async def save_clock(conn: asyncpg.Connection, clock: ClockMessage, run_id: UUID) -> None:
    """Store the clock. A repeated "paused" keeps updated_at: "online" is measured from when the pause began."""
    saved = await conn.fetchval(
        "UPDATE sim_clock SET sim_now = $1, speed = $2, paused = $3, scenario = $4, seed = $5,"
        " updated_at = CASE WHEN paused AND $3 THEN updated_at ELSE now() END"
        " WHERE id = 1 AND run_id = $6 RETURNING true",
        clock.sim_now, clock.speed, clock.paused, clock.scenario, clock.seed, run_id,
    )
    if not saved:
        raise StaleRun


async def read_clock(conn: asyncpg.Connection) -> dict[str, Any]:
    row = await conn.fetchrow("SELECT sim_now, speed, paused FROM sim_clock WHERE id = 1")
    return {"sim_now": iso(row["sim_now"]), "speed": row["speed"], "paused": row["paused"]}
