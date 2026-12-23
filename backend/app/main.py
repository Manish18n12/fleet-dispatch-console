"""FastAPI app: starts the DB pool, applies migrations, seeds, and serves the API."""

import asyncio
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api import admin, ai, drivers, orders, zones
from app.background import repeat
from app.db.migrate import apply_migrations
from app.db.pool import create_pool
from app.db.seed import seed_if_empty
from app.errors import add_error_handlers
from app.services.ai.client import LLMClient
from app.services.ai.config import LLMSettings
from app.services.assignment import expire_offers
from app.services.incidents import Reported, finish_waiting_notes
from app.services.load import LoadMeter
from app.services.roads import Roads
from app.timeutil import iso
from app.ws import dispatch, driver, ingest
from app.ws.driver_tabs import DriverTabs
from app.ws.hub import DispatchHub
from app.ws.simulators import Simulators

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")

EXPIRE_OFFERS_EVERY_S = 0.5
FINISH_NOTES_EVERY_S = 1.0


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    pool = await create_pool(os.environ["DATABASE_URL"])
    async with pool.acquire() as conn:
        applied = await apply_migrations(conn)
        seeded = await seed_if_empty(conn)
    log.info("Migrations applied: %s. Seeded: %s", applied or "none", seeded)
    load = LoadMeter()
    hub = DispatchHub(pool, load)
    await hub.start()
    app.state.pool, app.state.hub, app.state.simulators = pool, hub, Simulators()
    app.state.tabs, app.state.load = DriverTabs(pool), load
    app.state.roads = await asyncio.to_thread(Roads.load)
    app.state.llm = llm = LLMClient(LLMSettings.from_env())
    offer_timer = asyncio.create_task(repeat(EXPIRE_OFFERS_EVERY_S, _end_expired_offers))
    note_worker = asyncio.create_task(repeat(FINISH_NOTES_EVERY_S, _finish_notes))
    yield
    offer_timer.cancel()
    note_worker.cancel()
    await asyncio.gather(offer_timer, note_worker, return_exceptions=True)
    await llm.aclose()
    await hub.stop()
    await pool.close()


async def _end_expired_offers() -> None:
    async with app.state.pool.acquire() as conn:
        expired = await expire_offers(conn)
    for offer in expired:
        app.state.tabs.send_offer_expired(offer.driver_id, offer.order_id)
        await app.state.simulators.send_offer_expired(offer)


async def _finish_notes() -> None:
    """Notes from driver pages become incidents here, because the AI is too slow to wait for on their socket."""
    await finish_waiting_notes(app.state.pool, app.state.llm, _tell_drivers)


def _tell_drivers(reported: Reported) -> None:
    for order in reported.orders:
        app.state.tabs.send_order(order["driver_id"], order)


app = FastAPI(title="Fleet Dispatch Console", lifespan=lifespan)
add_error_handlers(app)
for module in (zones, admin, drivers, orders, ai, ingest, dispatch, driver):
    app.include_router(module.router)


@app.get("/health")
async def health(request: Request) -> JSONResponse:
    """Proves the backend can read the database, not just that the process is up."""
    try:
        async with request.app.state.pool.acquire() as conn:
            sim_now = await conn.fetchval("SELECT sim_now FROM sim_clock WHERE id = 1")
    except (OSError, asyncpg.PostgresError) as exc:
        log.warning("Health check could not read the database: %s", exc)
        return JSONResponse(status_code=503, content={"ok": False, "db": False, "sim_now": None})
    return JSONResponse(content={"ok": True, "db": True, "sim_now": iso(sim_now)})
