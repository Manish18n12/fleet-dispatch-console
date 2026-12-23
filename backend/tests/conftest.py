"""Shared fixtures. Database tests run in their own throwaway database on the Docker Postgres (port 5433), so they never touch the live demo data and can run while the simulator is running.
"""

import asyncio
import os
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator

import asyncpg
import pytest
import pytest_asyncio
from fastapi.testclient import TestClient

from app.db.migrate import apply_migrations
from app.db.seed import seed_if_empty
from app.main import app
from app.services.roads import Roads
from tests.live_helpers import RESET
from tests.order_helpers import Api, running_api

ADMIN_URL = os.environ.get("TEST_DATABASE_URL", "postgresql://fleet:fleet@localhost:5433/fleet")
ALL_TABLES = "sim_clock, zones, drivers, location_history, orders, assignments, incidents, events"


async def _with_connection(dsn: str, job: Callable[[asyncpg.Connection], Awaitable[object]]) -> None:
    conn = await asyncpg.connect(dsn)
    try:
        await job(conn)
    finally:
        await conn.close()


async def _start_fresh(conn: asyncpg.Connection) -> None:
    await conn.execute(f"TRUNCATE {ALL_TABLES} RESTART IDENTITY CASCADE")
    await conn.execute("ALTER SEQUENCE order_no RESTART; ALTER SEQUENCE incident_no RESTART")
    await seed_if_empty(conn)


def _run_admin_sql(sql: str) -> None:
    asyncio.run(_with_connection(ADMIN_URL, lambda conn: conn.execute(sql)))


@pytest.fixture(scope="session")
def test_db_url() -> Iterator[str]:
    """A new, migrated database for this test session, dropped at the end."""
    name = f"fleet_test_{uuid.uuid4().hex[:8]}"
    url = f"{ADMIN_URL.rsplit('/', 1)[0]}/{name}"
    _run_admin_sql(f"CREATE DATABASE {name}")
    try:
        asyncio.run(_with_connection(url, apply_migrations))
        yield url
    finally:
        _run_admin_sql(f"DROP DATABASE {name} WITH (FORCE)")


@pytest_asyncio.fixture
async def pool(test_db_url: str) -> AsyncIterator[asyncpg.Pool]:
    """A connection pool on the test database, freshly seeded: 4 zones, 50 drivers, sim clock at 09:00."""
    pool = await asyncpg.create_pool(test_db_url, min_size=1, max_size=10)
    async with pool.acquire() as conn:
        await _start_fresh(conn)
    yield pool
    await pool.close()


@pytest.fixture(scope="session")
def roads() -> Roads:
    return Roads.load()


@pytest_asyncio.fixture
async def api(
    pool: asyncpg.Pool, roads: Roads, test_db_url: str, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Api]:
    """The whole app called over HTTP from inside the event loop, so requests can really overlap."""
    monkeypatch.setenv("DATABASE_URL", test_db_url)
    monkeypatch.setattr(Roads, "load", lambda: roads)  # the same file every time: load it once per session
    async with running_api(pool) as running:
        yield running


@pytest.fixture
def client(test_db_url: str, roads: Roads, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """The whole app (REST and WebSockets) running on the freshly seeded test database."""
    asyncio.run(_with_connection(test_db_url, _start_fresh))
    monkeypatch.setenv("DATABASE_URL", test_db_url)
    monkeypatch.setattr(Roads, "load", lambda: roads)
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def fleet(client: TestClient) -> TestClient:
    """The app after a reset with two drivers, D0001 and D0002."""
    assert client.post("/api/admin/reset", json=RESET).json()["ok"] is True
    return client
