"""The delivery zones as GeoJSON, and how many drivers and orders each one has."""

from typing import Any

from fastapi import APIRouter, Request

from app.services.views import read_zone_summary, read_zones

router = APIRouter(prefix="/api")


@router.get("/zones")
async def get_zones(request: Request) -> dict[str, Any]:
    async with request.app.state.pool.acquire() as conn:
        return await read_zones(conn)


@router.get("/zones/summary")
async def get_zone_summary(request: Request) -> list[dict[str, Any]]:
    async with request.app.state.pool.acquire() as conn:
        return await read_zone_summary(conn)
