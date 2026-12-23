"""/ws/ingest: receives clock, GPS and route messages from the simulator (CONTRACTS.md section 4.1).

A bad message gets an `error` reply and the socket stays open: one bad sender must not stop the map.
"""

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

import asyncpg
from fastapi import APIRouter, WebSocket
from pydantic import ValidationError
from starlette.datastructures import State
from starlette.websockets import WebSocketDisconnect

from app.errors import DB_ERRORS, first_problem
from app.schemas import ClockMessage, GpsBatch, RouteMessage
from app.services.clock import StaleRun, read_clock, read_run_id, save_clock
from app.services.gps import SimTsInFuture, save_batch
from app.services.views import read_drivers

log = logging.getLogger(__name__)
router = APIRouter()

MAX_REASONS_SHOWN = 3
REPLACED_RUN_CODE = 4002  # a newer simulator run has started; the old simulator stops


class BadMessage(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@router.websocket("/ws/ingest")
async def ingest_socket(ws: WebSocket, run_id: UUID | None = None) -> None:
    await ws.accept()
    state = ws.app.state
    simulators = state.simulators
    async with state.pool.acquire() as conn:
        current_run = await read_run_id(conn)
        if run_id in (None, current_run):  # an old run's first message closes it below; until then it gets no offers
            async with simulators.control_lock:
                simulators.add(ws)
                await _send_controllers(ws, conn)
    try:
        await _read_messages(ws, state, run_id or current_run)
    finally:
        simulators.remove(ws)


async def _send_controllers(ws: WebSocket, conn: asyncpg.Connection) -> None:
    """A simulator that was disconnected may have missed a takeover or a release. A repeat changes nothing there."""
    for driver in await read_drivers(conn):
        await ws.send_json({
            "type": "control", "driver_id": driver["id"], "controller": driver["controller"], "loc": driver["loc"],
        })


async def _read_messages(ws: WebSocket, state: State, run_id: UUID) -> None:
    while (frame := await ws.receive())["type"] != "websocket.disconnect":
        try:
            error = await handle_frame(frame.get("text"), state, run_id)
        except StaleRun:
            log.info("Closed an old simulator's connection: a newer run has started")
            await ws.close(code=REPLACED_RUN_CODE, reason="A newer simulator run has started.")
            return
        if error is not None:
            log.warning("Refused on /ws/ingest: %s: %s", error.code, error)
            try:
                await ws.send_json({"type": "error", "code": error.code, "message": str(error)})
            except (RuntimeError, WebSocketDisconnect):
                return  # the simulator left before it could read the reply


async def handle_frame(text: str | None, state: State, run_id: UUID) -> BadMessage | None:
    """Work through one message. Returns what was wrong with it, or None. Raises StaleRun for an old run."""
    try:
        await _handle_message(_parse(text), state, run_id)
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


async def _handle_message(message: dict[str, Any], state: State, run_id: UUID) -> None:
    handler = HANDLERS.get(str(message.get("type")))
    if handler is None:
        raise BadMessage("unknown_type", "Unknown message type.")
    async with state.pool.acquire() as conn:
        await handler(message, conn, state, run_id)


async def _on_clock(message: dict[str, Any], conn: asyncpg.Connection, state: State, run_id: UUID) -> None:
    await save_clock(conn, ClockMessage.model_validate(message), run_id)
    clock = {"type": "clock", **await read_clock(conn)}
    state.hub.broadcast([clock])
    state.tabs.broadcast(clock)


async def _on_gps_batch(message: dict[str, Any], conn: asyncpg.Connection, state: State, run_id: UUID) -> None:
    batch = GpsBatch.model_validate(message)
    with state.load.time_write():
        result = await save_batch(conn, batch, run_id)
    state.load.count(len(batch.points), len(result.moved), len(result.refused))
    state.hub.driver_moved(result.moved)
    if result.refused:
        shown = "; ".join(result.refused[:MAX_REASONS_SHOWN])
        raise BadMessage("bad_points", f"{len(result.refused)} of {len(message['points'])} points refused: {shown}")


async def _on_route(message: dict[str, Any], conn: asyncpg.Connection, _: State, run_id: UUID) -> None:
    route = RouteMessage.model_validate(message)
    await conn.execute(
        "UPDATE drivers SET route = ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography"
        " WHERE id = $1 AND controller = 'sim' AND (SELECT run_id FROM sim_clock WHERE id = 1) = $3",
        route.driver_id, route.line.model_dump_json(), run_id,
    )


Handler = Callable[[dict[str, Any], asyncpg.Connection, State, UUID], Awaitable[None]]
HANDLERS: dict[str, Handler] = {"clock": _on_clock, "gps_batch": _on_gps_batch, "route": _on_route}
