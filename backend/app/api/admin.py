"""POST /api/admin/reset: every simulator run starts with this call."""

import logging

from fastapi import APIRouter, Request

from app.schemas import ResetRequest
from app.services.reset import reset_run

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/admin")


@router.post("/reset")
async def reset(body: ResetRequest, request: Request) -> dict[str, bool]:
    async with request.app.state.pool.acquire() as conn:
        await reset_run(conn, body)
    await request.app.state.hub.refresh_all()
    log.info("Reset for scenario %s, seed %s, %d drivers", body.scenario, body.seed, len(body.drivers))
    return {"ok": True}
