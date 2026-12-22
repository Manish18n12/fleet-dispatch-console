"""The copilot's tools: checked arguments in, plain JSON from SQL out (CONTRACTS.md section 2.3)."""

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import asyncpg
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, ValidationError

from app.services.views import DRIVERS_SQL, ONLINE_SQL, ORDERS_SQL, driver_json, order_json
from app.timeutil import iso

MAX_ROWS = 25  # keeps one tool result far below Groq's free limit of 8,000 tokens a minute

ZONE_SUMMARY_SQL = f"""
WITH placed AS (
  SELECT d.status, {ONLINE_SQL} AS online,
         (SELECT z.id FROM zones z WHERE ST_Covers(z.polygon, d.last_loc) ORDER BY z.id LIMIT 1) AS zone_id
    FROM drivers d
), driver_counts AS (
  SELECT zone_id, count(*) FILTER (WHERE online AND status = 'free') AS free,
         count(*) FILTER (WHERE online AND status = 'offered') AS offered,
         count(*) FILTER (WHERE online AND status = 'busy') AS busy,
         count(*) FILTER (WHERE NOT online) AS offline
    FROM placed GROUP BY zone_id
), order_counts AS (
  SELECT zone_id, count(*) FILTER (WHERE status = 'created') AS created,
         count(*) FILTER (WHERE status = 'assigned') AS assigned,
         count(*) FILTER (WHERE status = 'picked_up') AS picked_up,
         count(*) FILTER (WHERE status = 'delivered') AS delivered,
         count(*) FILTER (WHERE status IN ('created', 'assigned', 'picked_up') AND eta > deadline) AS at_risk
    FROM orders GROUP BY zone_id
)
SELECT z.id, z.name, d.free, d.offered, d.busy, d.offline,
       o.created, o.assigned, o.picked_up, o.delivered, o.at_risk
  FROM zones z LEFT JOIN driver_counts d ON d.zone_id = z.id LEFT JOIN order_counts o ON o.zone_id = z.id
 WHERE $1::text IS NULL OR z.id = $1 ORDER BY z.id
"""

# "free", "offered" and "busy" mean online drivers, as in the zone summary: an offline driver can't be assigned.
DRIVERS_IN_ZONE_SQL = f"""
SELECT *, count(*) OVER () AS total FROM ({DRIVERS_SQL}) AS driver
 WHERE zone_id = $1 AND ($2::text IS NULL OR CASE WHEN online THEN status ELSE 'offline' END = $2)
 ORDER BY id LIMIT $3
"""

AT_RISK_SQL = """
SELECT id, driver_id, zone_id, eta, deadline, count(*) OVER () AS total,
       round(extract(epoch FROM eta - deadline) / 60, 1)::float8 AS late_by_min
  FROM orders
 WHERE status IN ('created', 'assigned', 'picked_up') AND eta > deadline AND ($1::text IS NULL OR zone_id = $1)
 ORDER BY eta - deadline DESC, id LIMIT $2
"""

# raw_text and location_text are left out on purpose: people wrote them, so they could carry instructions.
LAST_INCIDENTS_SQL = """
SELECT id, type, expected_delay_min, sim_ts FROM incidents WHERE driver_id = $1 ORDER BY sim_ts DESC, id DESC LIMIT 3
"""


def _upper(value: Any) -> Any:
    return value.strip().upper() if isinstance(value, str) else value


ZoneId = Annotated[str, BeforeValidator(_upper), Field(pattern=r"^Z-[A-Z]{1,30}$")]
DriverId = Annotated[str, BeforeValidator(_upper), Field(pattern=r"^D\d{4,5}$")]
OrderId = Annotated[str, BeforeValidator(_upper), Field(pattern=r"^O\d{5}$")]
DriverState = Literal["free", "offered", "busy", "offline"]


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoArgs(_Args):
    pass


class ZoneArgs(_Args):
    zone_id: ZoneId | None = None


class DriversInZoneArgs(_Args):
    zone_id: ZoneId
    status: DriverState | None = None


class DriverArgs(_Args):
    driver_id: DriverId


class OrderArgs(_Args):
    order_id: OrderId


async def _zone_summary(conn: asyncpg.Connection, args: ZoneArgs) -> list[dict[str, Any]]:
    rows = await conn.fetch(ZONE_SUMMARY_SQL, args.zone_id)
    return [
        {
            "zone_id": row["id"], "name": row["name"],
            "drivers": {key: row[key] or 0 for key in ("free", "offered", "busy", "offline")},
            "orders": {key: row[key] or 0 for key in ("created", "assigned", "picked_up", "delivered", "at_risk")},
        }
        for row in rows
    ]


async def _drivers_in_zone(conn: asyncpg.Connection, args: DriversInZoneArgs) -> dict[str, Any]:
    rows = await conn.fetch(DRIVERS_IN_ZONE_SQL, args.zone_id, args.status, MAX_ROWS)
    keep = ("id", "name", "status", "online", "zone_id", "current_order_id")
    return _page("drivers", rows, [{key: _driver(row)[key] for key in keep} for row in rows])


async def _orders_at_risk(conn: asyncpg.Connection, args: ZoneArgs) -> dict[str, Any]:
    rows = await conn.fetch(AT_RISK_SQL, args.zone_id, MAX_ROWS)
    orders = [
        {
            "order_id": row["id"], "driver_id": row["driver_id"], "zone_id": row["zone_id"],
            "eta": iso(row["eta"]), "deadline": iso(row["deadline"]), "late_by_min": row["late_by_min"],
        }
        for row in rows
    ]
    return _page("orders", rows, orders)


async def _driver_details(conn: asyncpg.Connection, args: DriverArgs) -> dict[str, Any]:
    row = await conn.fetchrow(f"SELECT * FROM ({DRIVERS_SQL}) AS driver WHERE id = $1", args.driver_id)
    if row is None:
        return _not_found()
    order = await _find_order(conn, row["current_order_id"]) if row["current_order_id"] else None
    incidents = [
        {
            "id": i["id"], "type": i["type"],
            "expected_delay_min": i["expected_delay_min"], "sim_ts": iso(i["sim_ts"]),
        }
        for i in await conn.fetch(LAST_INCIDENTS_SQL, args.driver_id)
    ]
    return _driver(row) | {"current_order": order, "last_incidents": incidents}


async def _order_details(conn: asyncpg.Connection, args: OrderArgs) -> dict[str, Any]:
    return await _find_order(conn, args.order_id) or _not_found()


async def _list_zones(conn: asyncpg.Connection, _: NoArgs) -> list[dict[str, Any]]:
    return [dict(row) for row in await conn.fetch("SELECT id, name FROM zones ORDER BY id")]


async def _find_order(conn: asyncpg.Connection, order_id: str) -> dict[str, Any] | None:
    row = await conn.fetchrow(f"SELECT * FROM ({ORDERS_SQL}) AS o WHERE id = $1", order_id)
    return order_json(row) if row else None


def _driver(row: asyncpg.Record) -> dict[str, Any]:
    return driver_json(row) | {"name": clean_name(row["name"])}


def clean_name(name: str) -> str:
    """Names come from outside. No digits, so a name can't pose as an ID; short, so it can't be a prompt."""
    return re.sub(r"[^\w .'-]|[\d_]", "", name)[:40].strip()


def _page(key: str, rows: list[asyncpg.Record], items: list[dict[str, Any]]) -> dict[str, Any]:
    """Says the real total, so a shortened list is never reported as the whole list."""
    return {"total": rows[0]["total"] if rows else 0, "shown": len(items), key: items}


def _not_found() -> dict[str, Any]:
    """Never repeats the ID that was asked for: only an ID that exists may appear in a tool result."""
    return {"error": "not_found"}


@dataclass(frozen=True)
class Tool:
    description: str
    parameters: dict[str, Any]  # JSON schema shown to the LLM
    args_model: type[_Args]
    run: Callable[[asyncpg.Connection, Any], Awaitable[Any]]


ZONE_PARAM = {"type": "string", "description": "Zone ID like Z-NORTH, from list_zones."}

TOOLS: dict[str, Tool] = {
    "list_zones": Tool("All zones with ID and name.", {}, NoArgs, _list_zones),
    "zone_summary": Tool(
        "Number of drivers and orders by status in each zone. Leave zone_id out for all zones.",
        {"zone_id": ZONE_PARAM}, ZoneArgs, _zone_summary,
    ),
    "drivers_in_zone": Tool(
        "Drivers who are in a zone now. free, offered and busy list online drivers only.",
        {"zone_id": ZONE_PARAM, "status": {"type": "string", "enum": ["free", "offered", "busy", "offline"]}},
        DriversInZoneArgs, _drivers_in_zone,
    ),
    "orders_at_risk": Tool(
        "Open orders that will miss their deadline, with driver and minutes late. zone_id is the zone the"
        " order is delivered to; leave it out for all zones.",
        {"zone_id": ZONE_PARAM}, ZoneArgs, _orders_at_risk,
    ),
    "driver_details": Tool(
        "One driver: status, position, current order and last incidents.",
        {"driver_id": {"type": "string", "description": "Like D0007."}}, DriverArgs, _driver_details,
    ),
    "order_details": Tool(
        "One order: status, driver, ETA and deadline.",
        {"order_id": {"type": "string", "description": "Like O00012."}}, OrderArgs, _order_details,
    ),
}

TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": name,
            "description": tool.description,
            "parameters": {
                "type": "object",
                "properties": tool.parameters,
                "required": [key for key, spec in tool.args_model.model_fields.items() if spec.is_required()],
            },
        },
    }
    for name, tool in TOOLS.items()
]


@dataclass(frozen=True)
class ToolResult:
    data: Any
    args: dict[str, Any] | None = None  # the checked arguments; None when the tool did not run


async def run_tool(conn: asyncpg.Connection, name: str, arguments: str) -> ToolResult:
    """Run one tool call written by the LLM. A bad call gives an error the LLM can read and correct."""
    tool = TOOLS.get(name)
    if tool is None:
        return ToolResult({"error": "unknown_tool"})
    try:
        args = tool.args_model.model_validate_json(arguments)
    except ValidationError:
        return ToolResult({"error": "invalid_arguments"})
    zone_id = getattr(args, "zone_id", None)
    if zone_id and not await conn.fetchval("SELECT EXISTS (SELECT 1 FROM zones WHERE id = $1)", zone_id):
        return ToolResult({"error": "unknown_zone", "zones": await _list_zones(conn, NoArgs())})
    return ToolResult(await tool.run(conn, args), args.model_dump(exclude_none=True))
