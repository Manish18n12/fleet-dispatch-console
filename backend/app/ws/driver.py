"""/ws/driver/{driver_id}: one driver's browser tab (CONTRACTS.md section 4.3)."""

import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, WebSocket
from pydantic import TypeAdapter, ValidationError
from starlette.datastructures import State

from app.errors import DB_ERRORS, Refused, first_problem
from app.schemas import QueuedItem, QueuedMessage, TakeoverMessage
from app.services import device
from app.ws.driver_tabs import TRY_AGAIN_CODE, UNKNOWN_DRIVER_CODE, DriverTab

log = logging.getLogger(__name__)
router = APIRouter()

QUEUED_ITEM: TypeAdapter[QueuedItem] = TypeAdapter(QueuedItem)


class BadMessage(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@router.websocket("/ws/driver/{driver_id}")
async def driver_socket(ws: WebSocket, driver_id: str) -> None:
    await ws.accept()
    tabs = ws.app.state.tabs
    tab = DriverTab(ws, driver_id)
    tabs.add(tab)  # before reading the state, so an offer made meanwhile is not missed
    sender = asyncio.create_task(tab.run_sender())
    reader = asyncio.create_task(_serve(ws.app.state, tab))
    try:
        await asyncio.wait([sender, reader], return_when=asyncio.FIRST_COMPLETED)
        if reader.done():
            await asyncio.wait([sender], timeout=1)  # let the close code go out
    finally:
        tabs.remove(tab)
        for job in (sender, reader):
            job.cancel()
        for error in await asyncio.gather(sender, reader, return_exceptions=True):
            if isinstance(error, Exception):
                log.info("The connection of driver page %s ended: %r", driver_id, error)


async def _serve(state: State, tab: DriverTab) -> None:
    """Hello, then one message after another: the next one is read only when this one is done."""
    try:
        if not await state.tabs.send_hello(tab):
            tab.close(UNKNOWN_DRIVER_CODE)
            return
        while (frame := await tab.ws.receive())["type"] != "websocket.disconnect":
            try:
                await _handle(state, tab, frame.get("text"))
            except BadMessage as exc:
                tab.send({"type": "error", "code": exc.code, "message": str(exc)})
            except ValidationError as exc:
                tab.send({"type": "error", "code": "bad_message", "message": first_problem(exc)})
            except Refused as exc:
                tab.send({"type": "error", "code": exc.code, "message": str(exc)})
    except DB_ERRORS as exc:
        log.error("Could not save a message of driver %s: %r", tab.driver_id, exc)
    tab.close(TRY_AGAIN_CODE)


async def _handle(state: State, tab: DriverTab, text: str | None) -> None:
    try:
        message = json.loads(text or "")
    except (ValueError, RecursionError):
        raise BadMessage("bad_message", "The message is not JSON text.") from None
    handler = HANDLERS.get(str(message.get("type"))) if isinstance(message, dict) else None
    if handler is None:
        raise BadMessage("unknown_type", "Unknown message type.")
    await handler(state, tab, message)


async def _on_takeover(state: State, tab: DriverTab, message: dict[str, Any]) -> None:
    tab_id = TakeoverMessage.model_validate(message).tab_id
    async with state.tabs.lock(tab.driver_id), state.simulators.control_lock:
        async with state.pool.acquire() as conn:
            handover = await device.take_over(conn, tab.driver_id)
        state.tabs.activate(tab, tab_id)
        tab.send({"type": "control", "controller": "human", "last_seq": handover.last_seq})
        await state.simulators.send_control(tab.driver_id, "human", handover.loc)


async def _on_release(state: State, tab: DriverTab, _: dict[str, Any]) -> None:
    async with state.tabs.lock(tab.driver_id), state.simulators.control_lock:
        if not state.tabs.is_active(tab):
            raise BadMessage("not_taken_over", "This tab does not drive this driver.")
        async with state.pool.acquire() as conn:
            handover = await device.release(conn, tab.driver_id)
        state.tabs.deactivate(tab)
        tab.send({"type": "control", "controller": "sim", "last_seq": handover.last_seq})
        await state.simulators.send_control(tab.driver_id, "sim", handover.loc)
        if handover.open_offer:  # it came in just before the release: the simulator answers it now
            await state.simulators.send_offer(handover.open_offer)


async def _on_queued(state: State, tab: DriverTab, message: dict[str, Any]) -> None:
    queued = QueuedMessage.model_validate(message)
    outcome = await _apply(state, tab, queued)
    if outcome.location:
        state.load.points_moved += 1  # the scale test compares this with what the page got
        state.hub.driver_moved([{**outcome.location, "sent_at": queued.sent_at, "backlog": queued.backlog}])
    if outcome.order:
        state.tabs.send_order(tab.driver_id, outcome.order)
    tab.send({"type": "ack", "seq": queued.seq, "result": outcome.result, "error": outcome.error})


async def _apply(state: State, tab: DriverTab, queued: QueuedMessage) -> device.Outcome:
    try:
        item = QUEUED_ITEM.validate_python(queued.item)
    except ValidationError:
        item = None
    async with state.tabs.lock(tab.driver_id):  # so no item of the old tab is saved after a takeover
        if not state.tabs.is_active(tab):
            return device.not_taken_over(tab.driver_id)
        async with state.pool.acquire() as conn:
            return await device.apply_item(conn, state.roads, tab.driver_id, queued.seq, queued.sim_ts, item)


HANDLERS = {"takeover": _on_takeover, "release": _on_release, "queued": _on_queued}
