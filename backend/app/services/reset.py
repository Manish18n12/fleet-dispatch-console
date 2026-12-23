"""Start a run from a clean state: every simulator run calls this first (CONTRACTS.md section 2)."""

from uuid import UUID

import asyncpg

from app.schemas import ResetRequest

# drivers comes first because every other transaction also locks drivers first, so we can't deadlock.
# zones stay: they are the city, not part of a run.
CLEAR_TABLES = "TRUNCATE drivers, orders, assignments, incidents, voice_notes, events, location_history"


async def reset_run(conn: asyncpg.Connection, request: ResetRequest) -> UUID:
    """Returns the new run's ID."""
    async with conn.transaction():
        await conn.execute(CLEAR_TABLES)
        # Same run, same order IDs. event_id is left alone so a page never sees an old number twice.
        await conn.execute("ALTER SEQUENCE order_no RESTART; ALTER SEQUENCE incident_no RESTART")
        await conn.execute(
            "INSERT INTO drivers (id, name, last_loc, last_sim_ts)"
            " SELECT d.id, d.name, ST_SetSRID(ST_MakePoint(d.lng, d.lat), 4326)::geography, $5"
            " FROM unnest($1::text[], $2::text[], $3::float8[], $4::float8[]) AS d(id, name, lat, lng)",
            [d.id for d in request.drivers], [d.name for d in request.drivers],
            [d.lat for d in request.drivers], [d.lng for d in request.drivers],
            request.start,
        )
        return await conn.fetchval(
            "UPDATE sim_clock SET sim_now = $1, speed = $2, paused = false, scenario = $3, seed = $4,"
            " run_id = gen_random_uuid(), updated_at = now() WHERE id = 1 RETURNING run_id",
            request.start, request.speed, request.scenario, request.seed,
        )
