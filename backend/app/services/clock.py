"""The simulated clock: the simulator owns it, the server keeps the latest value."""

from typing import Any

import asyncpg

from app.schemas import ClockMessage
from app.timeutil import iso


async def save_clock(conn: asyncpg.Connection, clock: ClockMessage) -> None:
    """Store the clock. A repeated "paused" keeps updated_at: "online" is measured from when the pause began."""
    await conn.execute(
        "UPDATE sim_clock SET sim_now = $1, speed = $2, paused = $3, scenario = $4, seed = $5,"
        " updated_at = CASE WHEN paused AND $3 THEN updated_at ELSE now() END WHERE id = 1",
        clock.sim_now, clock.speed, clock.paused, clock.scenario, clock.seed,
    )


async def read_clock(conn: asyncpg.Connection) -> dict[str, Any]:
    row = await conn.fetchrow("SELECT sim_now, speed, paused FROM sim_clock WHERE id = 1")
    return {"sim_now": iso(row["sim_now"]), "speed": row["speed"], "paused": row["paused"]}
