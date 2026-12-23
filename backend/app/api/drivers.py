"""REST for drivers and road routes (CONTRACTS.md section 2)."""

import asyncio
from typing import Annotated, Any

from fastapi import APIRouter, Path, Query, Request
from pydantic import TypeAdapter, ValidationError

from app.errors import Refused
from app.schemas import LatLng
from app.services.views import read_driver, read_drivers, read_order, read_route_ahead, read_trail

router = APIRouter(prefix="/api")
DriverId = Annotated[str, Path(pattern=r"^D[0-9]{4,5}$")]
Json = dict[str, Any]
POINT = TypeAdapter(LatLng)


@router.get("/drivers")
async def list_drivers(request: Request) -> list[Json]:
    async with request.app.state.pool.acquire() as conn:
        return await read_drivers(conn)


@router.get("/drivers/{driver_id}")
async def get_driver(driver_id: DriverId, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        driver = _known(await read_driver(conn, driver_id), driver_id)
        order_id = driver["current_order_id"]
        return {**driver, "current_order": await read_order(conn, order_id) if order_id else None}


@router.get("/drivers/{driver_id}/trail")
async def get_trail(driver_id: DriverId, request: Request, minutes: Annotated[int, Query(ge=1, le=120)] = 30) -> Json:
    async with request.app.state.pool.acquire() as conn:
        return _known(await read_trail(conn, driver_id, minutes), driver_id)


@router.get("/drivers/{driver_id}/route")
async def get_driver_route(driver_id: DriverId, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        return _known(await read_route_ahead(conn, driver_id), driver_id)


@router.get("/route")
async def get_route(start: Annotated[str, Query(alias="from")], to: str, request: Request) -> Json:
    path = await asyncio.to_thread(request.app.state.roads.path, _point(start), _point(to))
    return {"line": path.line(), "distance_m": round(path.distance_m, 1), "duration_s": round(path.duration_s, 1)}


def _known(found: Json | None, driver_id: str) -> Json:
    if found is None:
        raise Refused(404, "driver_not_found", f"There is no driver {driver_id}.")
    return found


def _point(text: str) -> tuple[float, float]:
    try:
        lat, lng = text.split(",")
        point = POINT.validate_python({"lat": lat, "lng": lng})
    except (ValueError, ValidationError):
        raise Refused(422, "invalid_request", "from and to must look like 13.05,80.24.") from None
    return point.lat, point.lng
