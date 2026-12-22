"""The one asyncpg connection pool the app shares."""

import asyncio
import logging

import asyncpg

log = logging.getLogger(__name__)


async def create_pool(dsn: str, attempts: int = 30) -> asyncpg.Pool:
    """Connect, retrying for a while: Postgres can still be starting when the backend boots."""
    for attempt in range(1, attempts + 1):
        try:
            return await asyncpg.create_pool(dsn, min_size=1, max_size=10)
        except (OSError, asyncpg.PostgresError) as exc:
            if attempt == attempts:
                raise
            log.warning("Database not ready (%s), retry %d/%d", exc, attempt, attempts)
            await asyncio.sleep(1)
    raise RuntimeError("unreachable")
