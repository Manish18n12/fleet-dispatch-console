"""Shared fixtures. Database tests run in their own throwaway database on the Docker Postgres (port 5433),

so they never touch the live demo data and can run while the simulator is running.
"""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator, Iterator

import asyncpg
import pytest
import pytest_asyncio

from app.db.migrate import apply_migrations
from app.db.seed import seed_if_empty

ADMIN_URL = os.environ.get("TEST_DATABASE_URL", "postgresql://fleet:fleet@localhost:5433/fleet")
ALL_TABLES = "sim_clock, zones, drivers, location_history, orders, assignments, incidents, events"


async def _run_admin_sql(sql: str) -> None:
    conn = await asyncpg.connect(ADMIN_URL)
    try:
        await conn.execute(sql)
    finally:
        await conn.close()


async def _migrate(dsn: str) -> None:
    conn = await asyncpg.connect(dsn)
    try:
        await apply_migrations(conn)
    finally:
        await conn.close()


@pytest.fixture(scope="session")
def test_db_url() -> Iterator[str]:
    """A new, migrated database for this test session, dropped at the end."""
    name = f"fleet_test_{uuid.uuid4().hex[:8]}"
    url = f"{ADMIN_URL.rsplit('/', 1)[0]}/{name}"
    asyncio.run(_run_admin_sql(f"CREATE DATABASE {name}"))
    try:
        asyncio.run(_migrate(url))
        yield url
    finally:
        asyncio.run(_run_admin_sql(f"DROP DATABASE {name} WITH (FORCE)"))


@pytest_asyncio.fixture
async def pool(test_db_url: str) -> AsyncIterator[asyncpg.Pool]:
    """A connection pool on the test database, freshly seeded: 4 zones, 50 drivers, sim clock at 09:00."""
    pool = await asyncpg.create_pool(test_db_url, min_size=1, max_size=10)
    async with pool.acquire() as conn:
        await conn.execute(f"TRUNCATE {ALL_TABLES} RESTART IDENTITY CASCADE")
        await conn.execute("ALTER SEQUENCE order_no RESTART; ALTER SEQUENCE incident_no RESTART")
        await seed_if_empty(conn)
    yield pool
    await pool.close()
