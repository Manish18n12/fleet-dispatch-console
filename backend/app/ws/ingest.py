"""/ws/ingest: receives clock, GPS and route messages from the simulator (CONTRACTS.md section 4.1).

A bad message gets an `error` reply and the socket stays open: one bad sender must not stop the map.
"""

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg
from fastapi import APIRouter, WebSocket
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from app.errors import DB_ERRORS, first_problem
from app.schemas import ClockMessage, GpsBatch, RouteMessage
from app.services.clock import read_clock, save_clock
from app.services.gps import SimTsInFuture, save_batch
from app.ws.hub import DispatchHub

log = logging.getLogger(__name__)
router = APIRouter()

MAX_REASONS_SHOWN = 3


class BadMessage(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@router.websocket("/ws/ingest")
async def ingest_socket(ws: WebSocket) -> None:
    await ws.accept()
    pool, hub = ws.app.state.pool, ws.app.state.hub
    while (frame := await ws.receive())["type"] != "websocket.disconnect":
        error = await handle_frame(frame.get("text"), pool, hub)
        if error is not None:
            log.warning("Refused on /ws/ingest: %s: %s", error.code, error)
            try:
                await ws.send_json({"type": "error", "code": error.code, "message": str(error)})
            except (RuntimeError, WebSocketDisconnect):
                return  # the simulator left before it could read the reply


async def handle_frame(text: str | None, pool: asyncpg.Pool, hub: DispatchHub) -> BadMessage | None:
    """Work through one message. Returns what was wrong with it, or None."""
    try:
        await _handle_message(_parse(text), pool, hub)
    except BadMessage as exc:
        return exc
    except ValidationError as exc:
        return BadMessage("bad_message", first_problem(exc))
    except SimTsInFuture:
        return BadMessage("sim_ts_in_future", "sim_ts is far ahead of the simulated clock.")
    except DB_ERRORS as exc:
        log.error("Could not save a message from /ws/ingest: %r", exc)
        return BadMessage("server_error", "The message could not be saved.")
    return None


def _parse(text: str | None) -> dict[str, Any]:
    try:
        message = json.loads(text or "")
    except (ValueError, RecursionError):
        raise BadMessage("bad_message", "The message is not JSON text.") from None
    if not isinstance(message, dict):
        raise BadMessage("bad_message", "The message must be a JSON object.")
    return message


async def _handle_message(message: dict[str, Any], pool: asyncpg.Pool, hub: DispatchHub) -> None:
    handler = HANDLERS.get(str(message.get("type")))
    if handler is None:
        raise BadMessage("unknown_type", "Unknown message type.")
    async with pool.acquire() as conn:
        await handler(message, conn, hub)


async def _on_clock(message: dict[str, Any], conn: asyncpg.Connection, hub: DispatchHub) -> None:
    await save_clock(conn, ClockMessage.model_validate(message))
    hub.broadcast({"type": "clock", **await read_clock(conn)})


async def _on_gps_batch(message: dict[str, Any], conn: asyncpg.Connection, hub: DispatchHub) -> None:
    result = await save_batch(conn, GpsBatch.model_validate(message))
    hub.driver_moved(result.moved)
    if result.refused:
        shown = "; ".join(result.refused[:MAX_REASONS_SHOWN])
        raise BadMessage("bad_points", f"{len(result.refused)} of {len(message['points'])} points refused: {shown}")


async def _on_route(message: dict[str, Any], conn: asyncpg.Connection, hub: DispatchHub) -> None:
    route = RouteMessage.model_validate(message)
    await conn.execute(
        "UPDATE drivers SET route = ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography"
        " WHERE id = $1 AND controller = 'sim'",
        route.driver_id, route.line.model_dump_json(),
    )


Handler = Callable[[dict[str, Any], asyncpg.Connection, DispatchHub], Awaitable[None]]
HANDLERS: dict[str, Handler] = {"clock": _on_clock, "gps_batch": _on_gps_batch, "route": _on_route}
