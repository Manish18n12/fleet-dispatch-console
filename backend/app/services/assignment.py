"""Who gets the order: assign, accept, reject and the 30-second timeout.

Many of these can arrive at the same moment, but only one may win. Two rules make that safe (CONTRACTS.md 1.1, 1.2):
1. Never check first and change later. Every change says "only if it is still ...", in one UPDATE.
2. Everything that belongs together is in one transaction, always locking driver, then order, then events.
"""

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

import asyncpg

from app.errors import DB_ERRORS, Refused
from app.services.eta import trip_time
from app.services.events import record_event
from app.services.gps import check_not_in_future
from app.services.roads import Roads
from app.services.views import ONLINE_SQL, read_order

log = logging.getLogger(__name__)

OFFER_SECONDS = 30

TAKE_DRIVER = f"""
UPDATE drivers d SET status = 'offered'
 WHERE d.id = $1 AND d.status = 'free' AND {ONLINE_SQL}
RETURNING d.controller
"""
TAKE_ORDER = """
UPDATE orders SET status = 'assigned', driver_id = $2,
       eta = (SELECT sim_now FROM sim_clock WHERE id = 1) + $3::interval + delay_min * interval '1 minute'
 WHERE id = $1 AND status = 'created'
RETURNING id
"""
MAKE_OFFER = """
INSERT INTO assignments (order_id, driver_id, source, expires_at) VALUES ($1, $2, $3, now() + $4::interval)
RETURNING id, expires_at
"""
ACCEPT_OFFER = """
UPDATE assignments SET result = 'accepted', responded_at = now()
 WHERE order_id = $1 AND driver_id = $2 AND result = 'pending' AND expires_at > now()
RETURNING id
"""
REJECT_OFFER = """
UPDATE assignments SET result = 'rejected', responded_at = now()
 WHERE order_id = $1 AND driver_id = $2 AND result = 'pending'
RETURNING id
"""
EXPIRE_OFFER = """
UPDATE assignments SET result = 'expired', responded_at = now()
 WHERE id = $1 AND result = 'pending' AND expires_at <= now()
RETURNING id
"""


@dataclass(frozen=True)
class Assigned:
    order: dict[str, Any]
    assignment_id: int
    expires_at: datetime
    controller: str  # who must hear about the offer: the simulator or the driver's own tab


@dataclass(frozen=True)
class ExpiredOffer:
    order_id: str
    driver_id: str


async def assign_order(
    conn: asyncpg.Connection, roads: Roads, order_id: str, driver_id: str, source: Literal["manual", "ai", "rule"]
) -> Assigned:
    """Offer the order to the driver. The loser of a race gets 409 and nothing has changed."""
    trip = await _trip_via_pickup(conn, roads, order_id, driver_id)  # slow, so before any row is locked
    try:
        async with conn.transaction():
            controller = await conn.fetchval(TAKE_DRIVER, driver_id)
            if controller is None:
                raise await _why_not_driver(conn, driver_id)
            if await conn.fetchval(TAKE_ORDER, order_id, driver_id, trip) is None:
                raise Refused(409, "order_not_open", f"Order {order_id} is not waiting for a driver any more.")
            offer = await conn.fetchrow(MAKE_OFFER, order_id, driver_id, source, timedelta(seconds=OFFER_SECONDS))
            order = await read_order(conn, order_id)
            await record_event(conn, "order.assigned", order)
    except asyncpg.UniqueViolationError:
        # The database's own rule: one active order per driver. It holds even if the code above had a mistake.
        raise _driver_not_free(driver_id) from None
    return Assigned(order, offer["id"], offer["expires_at"], controller)


async def accept_offer(
    conn: asyncpg.Connection, roads: Roads, order_id: str, driver_id: str, sim_ts: datetime
) -> dict[str, Any]:
    trip = await _trip_via_pickup(conn, roads, order_id, driver_id)
    async with conn.transaction():
        await lock_driver(conn, driver_id)
        await check_not_in_future(conn, sim_ts)
        if await conn.fetchval(ACCEPT_OFFER, order_id, driver_id) is None:
            raise await _why_not_offer(conn, order_id, driver_id)
        await conn.execute("UPDATE drivers SET status = 'busy' WHERE id = $1", driver_id)
        await conn.execute(
            "UPDATE orders SET eta = (SELECT sim_now FROM sim_clock WHERE id = 1) + $2::interval"
            " + delay_min * interval '1 minute' WHERE id = $1",
            order_id, trip,
        )
        order = await read_order(conn, order_id)
        await record_event(conn, "order.accepted", order)
    return order


async def reject_offer(conn: asyncpg.Connection, order_id: str, driver_id: str, sim_ts: datetime) -> dict[str, Any]:
    async with conn.transaction():
        await lock_driver(conn, driver_id)
        await check_not_in_future(conn, sim_ts)
        if await conn.fetchval(REJECT_OFFER, order_id, driver_id) is None:
            raise await _why_not_offer(conn, order_id, driver_id)
        return await _give_back(conn, order_id, driver_id, "order.rejected")


async def expire_offers(conn: asyncpg.Connection) -> list[ExpiredOffer]:
    """End every offer whose 30 seconds are over. Returns the ones that ended here."""
    late = await conn.fetch(
        "SELECT id, order_id, driver_id FROM assignments WHERE result = 'pending' AND expires_at <= now() ORDER BY driver_id"
    )
    expired = []
    for offer in late:  # one transaction each, so one problem can't hold up the others
        try:
            if await _expire(conn, offer):
                expired.append(ExpiredOffer(offer["order_id"], offer["driver_id"]))
        except DB_ERRORS as exc:
            log.error("Could not end the offer of order %s, trying again soon: %r", offer["order_id"], exc)
    return expired


async def _expire(conn: asyncpg.Connection, offer: asyncpg.Record) -> bool:
    """False when the driver answered just before we got the lock."""
    async with conn.transaction():
        await lock_driver(conn, offer["driver_id"])
        if await conn.fetchval(EXPIRE_OFFER, offer["id"]) is None:
            return False
        await _give_back(conn, offer["order_id"], offer["driver_id"], "order.offer_expired")
        return True


async def lock_driver(conn: asyncpg.Connection, driver_id: str) -> str:
    """Hold the driver's row until the transaction ends. Returns the status."""
    status = await conn.fetchval("SELECT status FROM drivers WHERE id = $1 FOR UPDATE", driver_id)
    if status is None:
        raise Refused(404, "driver_not_found", f"There is no driver {driver_id}.")
    return status


async def _give_back(conn: asyncpg.Connection, order_id: str, driver_id: str, event_type: str) -> dict[str, Any]:
    """After a no or no answer: the driver is free again and the order waits for another one."""
    await conn.execute("UPDATE drivers SET status = 'free' WHERE id = $1", driver_id)
    # The delay belonged to this driver's way there, not to the next driver's.
    await conn.execute(
        "UPDATE orders SET status = 'created', driver_id = NULL, eta = NULL, delay_min = 0 WHERE id = $1", order_id
    )
    order = await read_order(conn, order_id)
    await record_event(conn, event_type, {**order, "previous_driver_id": driver_id})
    return order


async def _trip_via_pickup(conn: asyncpg.Connection, roads: Roads, order_id: str, driver_id: str) -> timedelta:
    """Driving time from the driver to the pickup and on to the dropoff."""
    order = await read_order(conn, order_id)
    if order is None:
        raise Refused(404, "order_not_found", f"There is no order {order_id}.")
    driver = await conn.fetchrow(
        "SELECT ST_Y(last_loc::geometry) AS lat, ST_X(last_loc::geometry) AS lng FROM drivers WHERE id = $1", driver_id
    )
    if driver is None:
        raise Refused(404, "driver_not_found", f"There is no driver {driver_id}.")
    if driver["lat"] is None:
        raise _driver_offline(driver_id)
    return await trip_time(roads, dict(driver), order["pickup"], order["dropoff"])


# --- which reason to give: read after the change failed, only for the message --------------------


async def _why_not_driver(conn: asyncpg.Connection, driver_id: str) -> Refused:
    status = await conn.fetchval("SELECT status FROM drivers WHERE id = $1", driver_id)
    return _driver_offline(driver_id) if status == "free" else _driver_not_free(driver_id)


async def _why_not_offer(conn: asyncpg.Connection, order_id: str, driver_id: str) -> Refused:
    last = await conn.fetchrow(
        "SELECT result, expires_at <= now() AS too_late FROM assignments"
        " WHERE order_id = $1 AND driver_id = $2 ORDER BY id DESC LIMIT 1",
        order_id, driver_id,
    )
    if last and (last["result"] == "expired" or (last["result"] == "pending" and last["too_late"])):
        return Refused(409, "offer_expired", f"The {OFFER_SECONDS} seconds to answer for order {order_id} are over.")
    return Refused(409, "offer_not_pending", f"Order {order_id} is not offered to driver {driver_id}.")


def _driver_not_free(driver_id: str) -> Refused:
    return Refused(409, "driver_not_free", f"Driver {driver_id} is not free.")


def _driver_offline(driver_id: str) -> Refused:
    return Refused(409, "driver_offline", f"Driver {driver_id} is offline.")
