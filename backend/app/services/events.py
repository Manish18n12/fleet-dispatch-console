"""Writing to the `events` table (CONTRACTS.md section 1, "Event order rule")."""

import json
from typing import Any

import asyncpg

EVENTS_LOCK = 42


async def record_event(conn: asyncpg.Connection, event_type: str, payload: dict[str, Any]) -> None:
    """Call this last in a transaction. The lock makes event numbers appear in order, so no page can miss one."""
    await conn.execute("SELECT pg_advisory_xact_lock($1)", EVENTS_LOCK)
    await conn.execute(
        "INSERT INTO events (type, payload, sim_ts) VALUES ($1, $2, (SELECT sim_now FROM sim_clock WHERE id = 1))",
        event_type, json.dumps(payload),
    )
