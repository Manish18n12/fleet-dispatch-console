"""Orders: create, cancel, pick up and deliver. Who gets an order is in assignment.py."""

import asyncio
from datetime import datetime
from typing import Any

import asyncpg

from app.errors import Refused
from app.schemas import LatLng, OrderCreate
from app.services.assignment import lock_driver
from app.services.eta import trip_time
from app.services.events import record_event
from app.services.gps import check_not_in_future
from app.services.roads import NoRoadNear, Roads
from app.services.views import read_order

MAX_ROAD_DISTANCE_M = 1000

INSERT_ORDER = """
INSERT INTO orders (scenario_ref, pickup, dropoff, zone_id, pickup_label, dropoff_label, created_sim, deadline)
SELECT $1, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography,
       (SELECT id FROM zones WHERE ST_Covers(polygon, ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography) ORDER BY id LIMIT 1),
       $6, $7, sim_now, $8 FROM sim_clock WHERE id = 1 AND sim_now < $8
RETURNING id
"""
PICK_UP = """
UPDATE orders SET status = 'picked_up', picked_up_sim = $3, eta = $3 + $4::interval + delay_min * interval '1 minute'
 WHERE id = $1 AND driver_id = $2 AND status = 'assigned' AND created_sim <= $3
RETURNING id
"""
DELIVER = """
UPDATE orders SET status = 'delivered', delivered_sim = $3, distance_m = $4
 WHERE id = $1 AND driver_id = $2 AND status = 'picked_up' AND picked_up_sim <= $3
RETURNING id
"""


async def create_order(conn: asyncpg.Connection, roads: Roads, new: OrderCreate) -> dict[str, Any]:
    pickup_label = await _label(conn, roads, new.pickup, "pickup")
    dropoff_label = await _label(conn, roads, new.dropoff, "dropoff")
    try:
        async with conn.transaction():
            order_id = await conn.fetchval(
                INSERT_ORDER, new.scenario_ref, new.pickup.lat, new.pickup.lng, new.dropoff.lat, new.dropoff.lng,
                pickup_label, dropoff_label, new.deadline,
            )
            if order_id is None:
                raise Refused(422, "deadline_passed", "The deadline must be later than the simulated time now.")
            order = await read_order(conn, order_id)
            await record_event(conn, "order.created", order)
    except asyncpg.UniqueViolationError:
        raise Refused(409, "scenario_ref_used", f"An order with scenario_ref {new.scenario_ref} exists already.") from None
    return order


async def cancel_order(conn: asyncpg.Connection, order_id: str) -> dict[str, Any]:
    async with conn.transaction():
        cancelled = await conn.fetchval(
            "UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status = 'created' RETURNING id", order_id
        )
        order = await _existing_order(conn, order_id)
        if cancelled is None:
            raise Refused(409, "order_not_open", f"Only an order without a driver can be cancelled. {_now(order)}")
        await record_event(conn, "order.cancelled", order)
    return order


async def pick_up(
    conn: asyncpg.Connection, roads: Roads, order_id: str, driver_id: str, sim_ts: datetime
) -> dict[str, Any]:
    order = await _existing_order(conn, order_id)
    trip = await trip_time(roads, order["pickup"], order["dropoff"])
    async with conn.transaction():
        # Not busy means the offer has no answer yet: the order says "assigned" in both cases.
        driver_accepted = await lock_driver(conn, driver_id) == "busy"
        await check_not_in_future(conn, sim_ts)
        if not driver_accepted or await conn.fetchval(PICK_UP, order_id, driver_id, sim_ts, trip) is None:
            raise await _why_not_step(conn, order_id, driver_id, "assigned", sim_ts, driver_accepted)
        order = await read_order(conn, order_id)
        await record_event(conn, "order.picked_up", order)
    return order


async def deliver(
    conn: asyncpg.Connection, order_id: str, driver_id: str, sim_ts: datetime, distance_m: float
) -> dict[str, Any]:
    async with conn.transaction():
        await lock_driver(conn, driver_id)
        await check_not_in_future(conn, sim_ts)
        if await conn.fetchval(DELIVER, order_id, driver_id, sim_ts, distance_m) is None:
            raise await _why_not_step(conn, order_id, driver_id, "picked_up", sim_ts, True)
        await conn.execute("UPDATE drivers SET status = 'free' WHERE id = $1", driver_id)
        order = await read_order(conn, order_id)
        await record_event(conn, "order.delivered", order)
    return order


async def _label(conn: asyncpg.Connection, roads: Roads, point: LatLng, which: str) -> str:
    """The nearest road name, or the zone name (CONTRACTS.md section 2.1, "Labels")."""
    place = (point.lat, point.lng)
    try:
        road = await asyncio.to_thread(roads.nearest, place)
    except NoRoadNear:
        road = None
    if road is None or road.distance_m > MAX_ROAD_DISTANCE_M:
        raise Refused(422, "not_near_a_road", f"The {which} is more than 1 km from every road we know.")
    if name := await asyncio.to_thread(roads.name_near, place):
        return name
    zone = await conn.fetchval(
        "SELECT name FROM zones ORDER BY polygon <-> ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography LIMIT 1", *place
    )
    return zone or "Unnamed road"


async def _existing_order(conn: asyncpg.Connection, order_id: str) -> dict[str, Any]:
    order = await read_order(conn, order_id)
    if order is None:
        raise Refused(404, "order_not_found", f"There is no order {order_id}.")
    return order


async def _why_not_step(
    conn: asyncpg.Connection, order_id: str, driver_id: str, needed: str, sim_ts: datetime, driver_accepted: bool
) -> Refused:
    """The change did nothing; find out why, only for the message."""
    order = await _existing_order(conn, order_id)
    if order["driver_id"] != driver_id:
        return Refused(409, "bad_status", f"Order {order_id} does not belong to driver {driver_id}.")
    if order["status"] != needed:
        return Refused(409, "bad_status", _now(order))
    if not driver_accepted:
        return Refused(409, "bad_status", f"Driver {driver_id} has not accepted order {order_id} yet.")
    return Refused(422, "bad_sim_ts", f"sim_ts {sim_ts.isoformat()} is before the step that came before it.")


def _now(order: dict[str, Any]) -> str:
    return f"Order {order['id']} is {order['status'].replace('_', ' ')} now."
