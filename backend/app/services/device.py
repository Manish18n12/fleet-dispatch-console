"""A driver taken over by a person: control, and the numbered messages of their browser tab (CONTRACTS.md section 4.3)."""

import asyncio
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

import asyncpg

from app.errors import Refused
from app.schemas import DeliveredItem, GpsItem, QueuedItem, StepItem, VoiceNoteItem
from app.services.assignment import accept_offer, lock_driver, reject_offer
from app.services.events import record_event
from app.services.gps import check_not_in_future, save_device_point
from app.services.orders import deliver, pick_up
from app.services.roads import Roads
from app.services.views import read_driver, read_order

SET_ROUTE = "UPDATE drivers SET route = ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)::geography WHERE id = $1"

# Only saved here: the AI may need many seconds, and this driver's next message must not wait for it.
# The order is saved too: when the AI has read the note, the driver may have delivered it and accepted another one.
SAVE_NOTE = """
INSERT INTO voice_notes (driver_id, text, loc, sim_ts, order_id)
SELECT d.id, $2, d.last_loc, $3, (SELECT o.id FROM orders o WHERE o.driver_id = d.id AND o.status IN ('assigned', 'picked_up'))
  FROM drivers d WHERE d.id = $1
"""


@dataclass(frozen=True)
class Handover:
    last_seq: int
    loc: dict[str, float] | None
    open_offer: dict[str, Any] | None  # the order whose offer has no answer yet


@dataclass(frozen=True)
class Outcome:
    result: Literal["applied", "duplicate", "rejected"]
    error: dict[str, str] | None = None
    order: dict[str, Any] | None = None     # after an order step
    location: dict[str, Any] | None = None  # when the driver moved: an entry for `locations`


async def take_over(conn: asyncpg.Connection, driver_id: str) -> Handover:
    """The person drives now. An order the driver already has stays theirs, with its route."""
    async with conn.transaction():
        await lock_driver(conn, driver_id)
        return await _set_controller(conn, driver_id, "human")


async def release(conn: asyncpg.Connection, driver_id: str) -> Handover:
    async with conn.transaction():
        if await lock_driver(conn, driver_id) == "busy":
            raise Refused(409, "order_active", "Finish the order first, then release the driver.")
        return await _set_controller(conn, driver_id, "sim")


async def _set_controller(conn: asyncpg.Connection, driver_id: str, controller: Literal["human", "sim"]) -> Handover:
    before = await read_driver(conn, driver_id)
    last_seq = await conn.fetchval(
        "UPDATE drivers SET controller = $2, last_seen = now(), route = CASE WHEN status = 'busy' THEN route END"
        " WHERE id = $1 RETURNING last_seq",
        driver_id, controller,
    )
    if before["controller"] != controller:
        await record_event(conn, "driver.control", {"driver_id": driver_id, "controller": controller})
    order_id = before["current_order_id"]
    order = await read_order(conn, order_id) if order_id else None
    return Handover(last_seq, before["loc"], order if order and order["offer"] else None)


async def apply_item(
    conn: asyncpg.Connection, roads: Roads, driver_id: str, seq: int, sim_ts: datetime, item: QueuedItem | None
) -> Outcome:
    """Do one queued item at most once: the item and its number are saved together, or neither is.

    `item` is None when it could not be read. It still uses up its number, or the tab would send it for ever.
    """
    async with conn.transaction():
        driver = await conn.fetchrow("SELECT controller, last_seq FROM drivers WHERE id = $1 FOR UPDATE", driver_id)
        if driver is None or driver["controller"] != "human":
            return not_taken_over(driver_id)
        if seq <= driver["last_seq"]:
            return Outcome("duplicate")
        await conn.execute("UPDATE drivers SET last_seq = $2 WHERE id = $1", driver_id, seq)
        try:
            async with conn.transaction():  # a refused step is undone alone; its number stays used
                return await _do(conn, roads, driver_id, seq, sim_ts, item)
        except Refused as refusal:
            return Outcome("rejected", {"code": refusal.code, "message": str(refusal)})


def not_taken_over(driver_id: str) -> Outcome:
    message = f"Driver {driver_id} is not taken over by this tab."
    return Outcome("rejected", {"code": "not_taken_over", "message": message})


async def _do(
    conn: asyncpg.Connection, roads: Roads, driver_id: str, seq: int, sim_ts: datetime, item: QueuedItem | None
) -> Outcome:
    match item:
        case GpsItem():
            return Outcome("applied", location=await save_device_point(conn, driver_id, item, sim_ts, seq))
        case StepItem(kind="accept"):
            order = await accept_offer(conn, roads, item.order_id, driver_id, sim_ts)
            await _plan_route(conn, roads, driver_id, order["pickup"])
        case StepItem(kind="reject"):
            order = await reject_offer(conn, item.order_id, driver_id, sim_ts)
        case StepItem(kind="picked_up"):
            order = await pick_up(conn, roads, item.order_id, driver_id, sim_ts)
            await _plan_route(conn, roads, driver_id, order["dropoff"])
        case DeliveredItem():
            order = await deliver(conn, item.order_id, driver_id, sim_ts, item.distance_m)
            await conn.execute("UPDATE drivers SET route = NULL WHERE id = $1", driver_id)
        case VoiceNoteItem():
            await check_not_in_future(conn, sim_ts)
            await conn.execute(SAVE_NOTE, driver_id, item.text, sim_ts)
            return Outcome("applied")
        case None:
            raise Refused(422, "bad_item", "The server could not read this update.")
    return Outcome("applied", order=order)


async def _plan_route(conn: asyncpg.Connection, roads: Roads, driver_id: str, target: dict[str, float]) -> None:
    """The simulator announces routes for its own drivers; for a person the server plans the same road path."""
    loc = (await read_driver(conn, driver_id))["loc"]
    path = await asyncio.to_thread(roads.path, (loc["lat"], loc["lng"]), (target["lat"], target["lng"]))
    await conn.execute(SET_ROUTE, driver_id, path.geojson())
