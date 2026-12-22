"""Health on the running stack (`docker compose up`), and schema and seed on the test database."""

import os

import asyncpg
import httpx
import pytest

BASE_URL = os.environ.get("BASE_URL", "http://localhost:8000")

EXPECTED_TABLES = {
    "sim_clock", "zones", "drivers", "location_history",
    "orders", "assignments", "incidents", "events",
}


def test_health_reads_database() -> None:
    response = httpx.get(f"{BASE_URL}/health", timeout=5)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["db"] is True
    assert body["sim_now"].startswith("2026-12-23T")


@pytest.mark.asyncio
async def test_schema_and_seed(pool: asyncpg.Pool) -> None:
    tables = {r["tablename"] for r in await pool.fetch("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")}
    assert EXPECTED_TABLES <= tables
    assert await pool.fetchval("SELECT count(*) FROM zones") == 4
    assert await pool.fetchval("SELECT count(*) FROM drivers WHERE status = 'free'") == 50
    # Every seed driver sits inside one of the zones, so the zone view has something to show.
    outside = await pool.fetchval(
        "SELECT count(*) FROM drivers d WHERE NOT EXISTS ("
        " SELECT 1 FROM zones z WHERE ST_Covers(z.polygon, d.last_loc))"
    )
    assert outside == 0
