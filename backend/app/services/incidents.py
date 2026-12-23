"""Problem notes: from the driver's words to an incident and later ETAs, all saved together (CONTRACTS.md section 2.4)."""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import asyncpg

from app.errors import Refused
from app.services.ai.client import LLMClient
from app.services.ai.incidents import ROAD_INCIDENTS, AffectedOrder, ExtractedIncident, extract_incident, find_affected_orders
from app.services.assignment import lock_driver
from app.services.clock import read_run_id
from app.services.events import record_event
from app.services.gps import check_not_in_future
from app.services.views import INCIDENTS_SQL, incident_json, read_driver, read_order
from app.timeutil import iso

log = logging.getLogger(__name__)

Json = dict[str, Any]

INSERT_INCIDENT = """
INSERT INTO incidents (driver_id, type, location_text, expected_delay_min, source, raw_text, sim_ts, loc, affected_order_ids)
VALUES ($1, $2, $3, $4, $5, $6, $7, ST_SetSRID(ST_MakePoint($9, $8), 4326)::geography, $10)
RETURNING *, ST_Y(loc::geometry) AS lat, ST_X(loc::geometry) AS lng
"""
# The inner SELECT locks the orders lowest ID first and remembers the old ETA. An empty ETA stays empty.
DELAY_ORDERS = """
UPDATE orders o SET delay_min = o.delay_min + $2, eta = o.eta + $3::interval
  FROM (SELECT id, eta FROM orders WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE) AS before
 WHERE o.id = before.id
RETURNING o.id AS order_id, before.eta AS old_eta, o.eta AS new_eta, o.delay_min
"""


DRIVER_PLACE = """
SELECT d.last_loc AS loc,
       (SELECT o.id FROM orders o WHERE o.driver_id = d.id AND o.status IN ('assigned', 'picked_up')) AS order_id
  FROM drivers d WHERE d.id = $1
"""


@dataclass(frozen=True)
class Place:
    lat: float
    lng: float
    order_id: str | None


@dataclass(frozen=True)
class Note:
    driver_id: str
    text: str
    sim_ts: datetime
    id: int | None = None  # the row in voice_notes; None when the note came over REST


@dataclass(frozen=True)
class Reported:
    incident: Json
    affected_orders: list[Json]  # [{order_id, old_eta, new_eta}]
    orders: list[Json]  # the same orders in full, so each driver_id can be told about the new ETA


async def read_incidents(conn: asyncpg.Connection) -> list[Json]:
    return [incident_json(row) for row in await conn.fetch(INCIDENTS_SQL)]


async def check_report(conn: asyncpg.Connection, driver_id: str, sim_ts: datetime) -> None:
    """Before the AI is asked: a request that will be refused must not cost quota."""
    if await read_driver(conn, driver_id) is None:
        raise _no_driver(driver_id)
    await check_not_in_future(conn, sim_ts)


async def report_incident(
    pool: asyncpg.Pool, llm: LLMClient, driver_id: str, text: str, sim_ts: datetime, note_id: int | None = None
) -> Reported | None:
    """Make one incident and delay the orders it affects. None when this voice note has its incident already."""
    note = Note(driver_id, text.strip(), sim_ts, note_id)
    async with pool.acquire() as conn:
        run_id = await read_run_id(conn)
    found = await extract_incident(llm, note.text)  # can take many seconds, so nothing may be locked yet
    to_lock = {driver_id}
    while True:
        async with pool.acquire() as conn, conn.transaction():
            for one_id in sorted(to_lock):
                await lock_driver(conn, one_id)
            place = await _place_of(conn, note, run_id)
            if place is None:
                return None
            blocks_road = found.type in ROAD_INCIDENTS and not await _is_over(conn, sim_ts, found.expected_delay_min)
            affected = await find_affected_orders(conn, driver_id, place.order_id, blocks_road, place.lat, place.lng)
            drivers = {order.driver_id for order in affected}
            if drivers <= to_lock:
                return await _save(conn, note, found, place, affected)
        # Taking more locks now could break "lowest ID first" and deadlock. So let go of all and start again with
        # the longer list. The list only grows, so this ends.
        to_lock |= drivers


async def finish_waiting_notes(pool: asyncpg.Pool, llm: LLMClient, on_reported: Callable[[Reported], None]) -> None:
    """Every saved note without an incident, oldest first. One try each: a note that fails waits for the next call."""
    async with pool.acquire() as conn:
        waiting = await conn.fetch("SELECT id, driver_id, text, sim_ts FROM voice_notes WHERE incident_id IS NULL ORDER BY id")
    for note in waiting:
        try:
            reported = await report_incident(pool, llm, note["driver_id"], note["text"], note["sim_ts"], note["id"])
            if reported:
                on_reported(reported)
        except Exception:  # whatever is wrong with this note, the ones behind it must not wait for it
            log.exception("Voice note %s has no incident yet; trying again later", note["id"])


async def _is_over(conn: asyncpg.Connection, sim_ts: datetime, delay_min: float) -> bool:
    """A note from an offline phone can arrive when the jam has gone. It must not delay drivers who pass there now."""
    return await conn.fetchval("SELECT sim_now >= $1 FROM sim_clock WHERE id = 1", sim_ts + timedelta(minutes=delay_min))


async def _place_of(conn: asyncpg.Connection, note: Note, run_id: UUID) -> Place | None:
    """Where it happened, and the order the driver had. Needs the driver's lock: with it, two workers can't both see the note as not done."""
    if await read_run_id(conn) != run_id:  # a reset came while the AI was reading
        if note.id is not None:
            return None  # the reset deleted the note too
        raise Refused(422, "bad_sim_ts", "A new run has started, and this note belongs to the one before it.")
    if note.id is None:
        sql, key = DRIVER_PLACE, note.driver_id
    else:
        sql, key = "SELECT loc, order_id FROM voice_notes WHERE id = $1 AND incident_id IS NULL", note.id
    row = await conn.fetchrow(f"SELECT ST_Y(loc::geometry) AS lat, ST_X(loc::geometry) AS lng, order_id FROM ({sql}) AS place", key)
    return Place(**row) if row else None


async def _save(
    conn: asyncpg.Connection, note: Note, found: ExtractedIncident, place: Place, affected: list[AffectedOrder]
) -> Reported:
    order_ids = sorted(order.order_id for order in affected)
    delay = found.expected_delay_min
    row = await conn.fetchrow(
        INSERT_INCIDENT, note.driver_id, found.type, found.location_text, delay, found.source, note.text, note.sim_ts,
        place.lat, place.lng, order_ids,
    )
    if note.id is not None:
        await conn.execute("UPDATE voice_notes SET incident_id = $2 WHERE id = $1", note.id, row["id"])
    delayed = await conn.fetch(DELAY_ORDERS, order_ids, delay, timedelta(minutes=delay))
    incident = incident_json(row)
    await record_event(conn, "incident.created", incident)
    changes = []
    for order in sorted(delayed, key=lambda order: order["order_id"]):
        change = {"order_id": order["order_id"], "old_eta": iso(order["old_eta"]), "new_eta": iso(order["new_eta"])}
        changes.append(change)
        await record_event(
            conn, "order.eta_updated", {**change, "delay_min": order["delay_min"], "incident_id": row["id"]}
        )
    return Reported(incident, changes, [await read_order(conn, order_id) for order_id in order_ids])


def _no_driver(driver_id: str) -> Refused:
    return Refused(404, "driver_not_found", f"There is no driver {driver_id}.")
