"""GET /api/zones: the delivery zones as GeoJSON."""

from typing import Any

from fastapi import APIRouter, Request

from app.services.views import read_zones

router = APIRouter(prefix="/api")


@router.get("/zones")
async def get_zones(request: Request) -> dict[str, Any]:
    async with request.app.state.pool.acquire() as conn:
        return await read_zones(conn)
