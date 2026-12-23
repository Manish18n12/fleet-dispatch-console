"""Reads database rows and turns them into the JSON shapes of CONTRACTS.md section 2.1."""

import json
from dataclasses import dataclass
from typing import Any

import asyncpg

from app.services.clock import read_clock
from app.timeutil import iso

# CONTRACTS.md section 0: while the clock is paused, measure from the moment the pause began.
ONLINE_SQL = (
    "COALESCE(d.last_seen >= (SELECT CASE WHEN paused THEN updated_at ELSE now() END FROM sim_clock WHERE id = 1)"
    " - interval '10 seconds', false)"
)

DRIVERS_SQL = f"""
SELECT d.id, d.name, d.status, d.controller, {ONLINE_SQL} AS online,
       ST_Y(d.last_loc::geometry) AS lat, ST_X(d.last_loc::geometry) AS lng, d.last_sim_ts,
       (SELECT z.id FROM zones z WHERE ST_Covers(z.polygon, d.last_loc) ORDER BY z.id LIMIT 1) AS zone_id,
       (SELECT o.id FROM orders o
         WHERE o.driver_id = d.id AND o.status IN ('assigned', 'picked_up')) AS current_order_id
  FROM drivers d ORDER BY d.id
"""

# CONTRACTS.md section 2.1: late already, or expected to be. GREATEST ignores an empty eta, so an order without a
# driver is at risk once its deadline has passed.
AT_RISK_SQL = (
    "(o.status IN ('created', 'assigned', 'picked_up')"
    " AND GREATEST(o.eta, (SELECT sim_now FROM sim_clock WHERE id = 1)) > o.deadline)"
)

ORDERS_SQL = f"""
SELECT o.*, {AT_RISK_SQL} AS at_risk, ST_Y(o.pickup::geometry) AS pickup_lat, ST_X(o.pickup::geometry) AS pickup_lng,
       ST_Y(o.dropoff::geometry) AS dropoff_lat, ST_X(o.dropoff::geometry) AS dropoff_lng,
       a.id AS assignment_id, a.expires_at
  FROM orders o LEFT JOIN assignments a ON a.order_id = o.id AND a.result = 'pending'
 WHERE ($1::text IS NULL OR o.id = $1) AND ($2::text IS NULL OR o.status = $2) ORDER BY o.id
"""

INCIDENTS_SQL = """
SELECT i.*, ST_Y(i.loc::geometry) AS lat, ST_X(i.loc::geometry) AS lng FROM incidents i ORDER BY i.id
"""


@dataclass(frozen=True)
class DispatchState:
    """What a dispatcher page needs when it opens or reconnects, all read at one moment."""

    hello: dict[str, Any]
    missed_events: list[dict[str, Any]]
    snapshot: dict[str, Any]


def driver_json(row: asyncpg.Record) -> dict[str, Any]:
    return {
        "id": row["id"], "name": row["name"], "status": row["status"], "controller": row["controller"],
        "online": row["online"], "loc": _point(row["lat"], row["lng"]), "sim_ts": iso(row["last_sim_ts"]),
        "zone_id": row["zone_id"], "current_order_id": row["current_order_id"],
    }


def order_json(row: asyncpg.Record) -> dict[str, Any]:
    offer = None
    if row["assignment_id"] is not None:
        offer = {"assignment_id": row["assignment_id"], "expires_at": iso(row["expires_at"])}
    return {
        "id": row["id"], "status": row["status"],
        "pickup": _point(row["pickup_lat"], row["pickup_lng"]),
        "dropoff": _point(row["dropoff_lat"], row["dropoff_lng"]),
        "pickup_label": row["pickup_label"], "dropoff_label": row["dropoff_label"],
        "zone_id": row["zone_id"], "created_sim": iso(row["created_sim"]), "deadline": iso(row["deadline"]),
        "driver_id": row["driver_id"], "eta": iso(row["eta"]), "delay_min": row["delay_min"],
        "at_risk": row["at_risk"],
        "picked_up_sim": iso(row["picked_up_sim"]), "delivered_sim": iso(row["delivered_sim"]),
        "distance_m": row["distance_m"], "offer": offer,
    }


def incident_json(row: asyncpg.Record) -> dict[str, Any]:
    return {
        "id": row["id"], "driver_id": row["driver_id"], "type": row["type"], "location_text": row["location_text"],
        "loc": _point(row["lat"], row["lng"]), "expected_delay_min": row["expected_delay_min"],
        "raw_text": row["raw_text"], "source": row["source"], "sim_ts": iso(row["sim_ts"]),
        "affected_order_ids": row["affected_order_ids"],
    }


def _event_json(row: asyncpg.Record) -> dict[str, Any]:
    return {
        "type": "event", "event_id": row["event_id"], "event_type": row["type"],
        "sim_ts": iso(row["sim_ts"]), "payload": json.loads(row["payload"]),
    }


def _point(lat: float | None, lng: float | None) -> dict[str, float] | None:
    return None if lat is None or lng is None else {"lat": lat, "lng": lng}


async def read_orders(conn: asyncpg.Connection, status: str | None = None) -> list[dict[str, Any]]:
    return [order_json(row) for row in await conn.fetch(ORDERS_SQL, None, status)]


async def read_order(conn: asyncpg.Connection, order_id: str) -> dict[str, Any] | None:
    row = await conn.fetchrow(ORDERS_SQL, order_id, None)
    return row and order_json(row)


async def read_events_after(conn: asyncpg.Connection, event_id: int, limit: int | None = None) -> list[dict[str, Any]]:
    rows = await conn.fetch("SELECT * FROM events WHERE event_id > $1 ORDER BY event_id LIMIT $2", event_id, limit)
    return [_event_json(row) for row in rows]


async def read_last_event_id(conn: asyncpg.Connection) -> int:
    """0 right after a reset has emptied the table; pages accept a lower number from a snapshot."""
    return await conn.fetchval("SELECT COALESCE(max(event_id), 0) FROM events")


async def read_dispatch_state(pool: asyncpg.Pool, last_event_id: int | None) -> DispatchState:
    """Read everything in one REPEATABLE READ transaction, so the snapshot and its event number match."""
    async with pool.acquire() as conn, conn.transaction(isolation="repeatable_read", readonly=True):
        # Wait for a running reset before this transaction's view of the data is fixed, or the page would see
        # emptied tables. A reset locks drivers first too, so the two can't deadlock.
        await conn.execute("LOCK TABLE drivers IN ACCESS SHARE MODE")
        drivers = [driver_json(row) for row in await conn.fetch(DRIVERS_SQL)]
        orders = await read_orders(conn)
        incidents = [incident_json(row) for row in await conn.fetch(INCIDENTS_SQL)]
        missed = [] if last_event_id is None else await read_events_after(conn, last_event_id)
        snapshot = {
            "type": "snapshot", "last_event_id": await read_last_event_id(conn),
            "drivers": drivers, "orders": orders, "incidents": incidents,
        }
        return DispatchState({"type": "hello", **await read_clock(conn)}, missed, snapshot)


async def read_zones(conn: asyncpg.Connection) -> dict[str, Any]:
    rows = await conn.fetch("SELECT id, name, ST_AsGeoJSON(polygon) AS polygon FROM zones ORDER BY id")
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "geometry": json.loads(row["polygon"]), "properties": {"id": row["id"], "name": row["name"]}}
            for row in rows
        ],
    }
