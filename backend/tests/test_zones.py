"""The delivery zones as PostGIS sees them: every road point is in exactly one, also after a changed zone list."""

import re
from pathlib import Path

import asyncpg
import pytest

from app.db.seed import seed_if_empty

ROAD_GRAPH = Path(__file__).resolve().parents[2] / "simulator/data/chennai_graph.graphml"


def road_points() -> list[tuple[float, float]]:
    """(lng, lat) of every junction and every bend in a road."""
    text = ROAD_GRAPH.read_text("utf-8")
    junctions = re.findall(r'<data key="d1">([\d.]+)</data>\s*<data key="d2">([\d.]+)</data>', text)
    bends = re.findall(r"(80\.\d+) (1[23]\.\d+)", text)
    return sorted({(float(lng), float(lat)) for lat, lng in junctions} | {(float(x), float(y)) for x, y in bends})


@pytest.mark.asyncio
async def test_every_road_point_is_in_exactly_one_zone(pool: asyncpg.Pool) -> None:
    points = road_points()
    assert len(points) > 10_000
    wrong = await pool.fetch(
        "SELECT p.lng, p.lat, count(z.id) AS zones FROM unnest($1::float8[], $2::float8[]) AS p(lng, lat)"
        " LEFT JOIN zones z ON ST_Covers(z.polygon, ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326)::geography)"
        " GROUP BY p.lng, p.lat HAVING count(z.id) <> 1",
        [lng for lng, _ in points], [lat for _, lat in points],
    )
    assert [tuple(row) for row in wrong] == []


@pytest.mark.asyncio
async def test_a_restart_brings_an_old_database_the_new_zones_and_keeps_its_data(pool: asyncpg.Pool) -> None:
    await pool.execute("UPDATE zones SET polygon = ST_MakeEnvelope(80.2, 13, 80.21, 13.01, 4326)::geography")
    await pool.execute("DELETE FROM drivers WHERE id <> 'D0001'")
    async with pool.acquire() as conn:
        assert await seed_if_empty(conn) is False
    assert await pool.fetchval("SELECT min(ST_Area(polygon)) FROM zones") > 50_000_000
    assert await pool.fetchval("SELECT count(*) FROM drivers") == 1
