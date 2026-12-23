"""POST /api/admin/reset: every simulator run starts with this call."""

import logging

from fastapi import APIRouter, Request

from app.schemas import ResetRequest
from app.services.reset import reset_run

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/admin")


@router.post("/reset")
async def reset(body: ResetRequest, request: Request) -> dict[str, bool | str]:
    async with request.app.state.pool.acquire() as conn:
        run_id = await reset_run(conn, body)
    request.app.state.load.reset()
    request.app.state.simulators.forget_all()
    await request.app.state.hub.refresh_all()
    await request.app.state.tabs.start_new_run()
    log.info("Reset for scenario %s, seed %s, %d drivers", body.scenario, body.seed, len(body.drivers))
    return {"ok": True, "run_id": str(run_id)}


@router.get("/load")
async def load(request: Request) -> dict[str, int | float | None]:
    """How much GPS arrived since the last reset and how long the database took to save it."""
    return request.app.state.load.read()
