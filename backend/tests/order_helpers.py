"""Set-up shared by the order tests: the real app on the test database, with calls that really run at the same time."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Any

import asyncpg
import httpx

from app.db.seed import SIM_START
from app.main import app

PICKUP = {"lat": 13.0604, "lng": 80.2496}
DROPOFF = {"lat": 13.0418, "lng": 80.2341}


def sim(minutes: float) -> str:
    return (SIM_START + timedelta(minutes=minutes)).isoformat()


class Api:
    """The REST calls the tests make, and direct looks into the database."""

    def __init__(self, http: httpx.AsyncClient, db: asyncpg.Pool) -> None:
        self.http = http
        self.db = db

    async def post(self, path: str, body: dict[str, Any] | None = None) -> httpx.Response:
        return await self.http.post(f"/api/orders{path}", json=body)

    async def new_order(self, **changes: Any) -> str:
        response = await self.post("", {"pickup": PICKUP, "dropoff": DROPOFF, "deadline": sim(60), **changes})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    async def assign(self, order_id: str, driver_id: str) -> httpx.Response:
        return await self.post(f"/{order_id}/assign", {"driver_id": driver_id, "source": "manual"})

    async def step(self, action: str, order_id: str, driver_id: str = "D0001", minutes: float = 0) -> httpx.Response:
        body: dict[str, Any] = {"driver_id": driver_id, "sim_ts": sim(minutes)}
        if action == "deliver":
            body["distance_m"] = 4200
        return await self.post(f"/{order_id}/{action}", body)

    async def order_in(self, status: str, driver_id: str = "D0001") -> str:
        """A new order, brought to the given status the normal way. "offered" is assigned without an answer yet."""
        order_id = await self.new_order()
        if status == "cancelled":
            assert (await self.post(f"/{order_id}/cancel")).status_code == 200
        path = {"offered": [], "assigned": ["accept"], "picked_up": ["accept", "pickup"],
                "delivered": ["accept", "pickup", "deliver"]}.get(status)
        if path is not None:
            assert (await self.assign(order_id, driver_id)).status_code == 200
            for action in path:
                assert (await self.step(action, order_id, driver_id)).status_code == 200
        return order_id

    async def state(self, order_id: str, driver_id: str = "D0001") -> tuple[str, str | None, str]:
        """(order status, order's driver, driver status)"""
        order = await self.db.fetchrow("SELECT status, driver_id FROM orders WHERE id = $1", order_id)
        return order["status"], order["driver_id"], await self.driver_status(driver_id)

    async def driver_status(self, driver_id: str) -> str:
        return await self.db.fetchval("SELECT status FROM drivers WHERE id = $1", driver_id)

    async def events(self) -> list[str]:
        return [row["type"] for row in await self.db.fetch("SELECT type FROM events ORDER BY event_id")]


@asynccontextmanager
async def running_api(pool: asyncpg.Pool) -> AsyncIterator[Api]:
    """The app with its background jobs. `pool` is the test's own, so checks don't use the app's connections."""
    await pool.execute("UPDATE drivers SET last_seen = now() + interval '1 hour'")  # everyone stays online
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=30) as http:
            yield Api(http, pool)


async def while_locked(db: asyncpg.Pool, driver_id: str, *jobs: Callable[[], Awaitable[Any]]) -> list[Any]:
    """Hold the driver's row, start the jobs one after another, wait until all are stuck on it, then let go.

    This makes "at the same moment" certain instead of a matter of luck.
    """
    async with db.acquire() as holder:
        async with holder.transaction():
            await holder.execute("SELECT 1 FROM drivers WHERE id = $1 FOR UPDATE", driver_id)
            tasks = []
            for job in jobs:
                tasks.append(asyncio.ensure_future(job()))
                await _wait_for_blocked(db, len(tasks))
        return await asyncio.gather(*tasks)


async def _wait_for_blocked(db: asyncpg.Pool, count: int) -> None:
    async with asyncio.timeout(10):
        while await db.fetchval(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        ) < count:
            await asyncio.sleep(0.01)
