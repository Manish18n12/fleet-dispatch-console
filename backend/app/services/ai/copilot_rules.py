"""Copilot without an LLM: keywords pick a tool and a fixed sentence reports what it returned."""

import json
import re
from typing import Any

from app.services.ai.guard import CheckedAnswer, check_answer, normalise_ids
from app.services.ai.turn import Turn

LATE_WORDS = re.compile(r"\b(late|miss|missed|missing|deadlines?|risk|delay|delayed|delays|on time)\b", re.IGNORECASE)
STATE_WORDS = {
    "offline": r"\boffline\b",
    "free": r"\b(free|available|idle)\b",
    "busy": r"\bbusy\b",
    "offered": r"\boffered\b",
}


async def rule_answer(turn: Turn, question: str) -> CheckedAnswer:
    """Goes through the same ID check as an LLM answer."""
    question, ids = normalise_ids(question)
    if ids:
        sentences = [await _about_id(turn, one_id) for one_id in sorted(ids)[:3]]
    else:
        zone_ids = _zones_in(question, turn.facts.zones) or [None]
        sentences = [await _about_zone(turn, question, zone_id) for zone_id in zone_ids]
    return check_answer(" ".join(sentences), turn.facts)


def _zones_in(question: str, zones: dict[str, str]) -> list[str]:
    """ "North Zone", "north" and "Z-NORTH" all mean Z-NORTH."""
    words = set(re.findall(r"\w+", question.lower()))
    return [zone_id for zone_id, name in zones.items() if name.lower().removesuffix(" zone") in words]


async def _about_id(turn: Turn, one_id: str) -> str:
    if one_id.startswith("O"):
        order = await _run(turn, "order_details", order_id=one_id)
        return "That order was not found." if "error" in order else _order_sentence(order)
    driver = await _run(turn, "driver_details", driver_id=one_id)
    if "error" in driver:
        return "That driver was not found."
    state = driver["status"] if driver["online"] else f"offline (last status {driver['status']})"
    place = turn.facts.zones.get(driver["zone_id"], "no zone")
    order = f" {_order_sentence(driver['current_order'])}" if driver["current_order"] else " No active order."
    return f"{driver['id']} is {state}, in {place}.{order}"


def _order_sentence(order: dict[str, Any]) -> str:
    who = f" with {order['driver_id']}" if order["driver_id"] else ""
    eta = f", ETA {_clock_time(order['eta'])}" if order["eta"] else ""
    risk = " It will miss its deadline." if order["at_risk"] and not order["delivered_sim"] else ""
    status = order["status"].replace("_", " ")
    return f"{order['id']} is {status}{who}{eta}, deadline {_clock_time(order['deadline'])}.{risk}"


async def _about_zone(turn: Turn, question: str, zone_id: str | None) -> str:
    if LATE_WORDS.search(question):
        return await _late_sentence(turn, zone_id)
    state = next((name for name, words in STATE_WORDS.items() if re.search(words, question, re.IGNORECASE)), None)
    if zone_id and state:
        return await _drivers_sentence(turn, zone_id, state)
    summary = await _run(turn, "zone_summary", zone_id=zone_id)
    return " ".join(_summary_sentence(zone) for zone in summary)


async def _late_sentence(turn: Turn, zone_id: str | None) -> str:
    found = await _run(turn, "orders_at_risk", zone_id=zone_id)
    # An order counts when it goes to the zone or its driver is there now, so say so.
    place = f" with a driver in {turn.facts.zones[zone_id]} or going there" if zone_id else ""
    if not found["orders"]:
        return f"No open order{place} is expected to miss its deadline."
    items = [
        f"{o['driver_id'] or 'no driver yet'} ({o['order_id']}, {o['late_by_min']:g} min late)" for o in found["orders"]
    ]
    return f"Open orders{place} that will miss their deadline: {', '.join(items)}.{_rest(found)}"


async def _drivers_sentence(turn: Turn, zone_id: str, state: str) -> str:
    found = await _run(turn, "drivers_in_zone", zone_id=zone_id, status=state)
    place = turn.facts.zones[zone_id]
    if not found["drivers"]:
        return f"No {state} drivers in {place}."
    return f"Drivers {state} in {place}: {', '.join(d['id'] for d in found['drivers'])}.{_rest(found)}"


def _summary_sentence(zone: dict[str, Any]) -> str:
    # Numbers go before the word: "drivers 5" would look like driver D0005 to the ID check.
    drivers = ", ".join(f"{count} {state}" for state, count in zone["drivers"].items())
    orders = zone["orders"]
    return (
        f"{zone['name']} drivers: {drivers}. Orders: {orders['created']} waiting,"
        f" {orders['assigned'] + orders['picked_up']} active, {orders['at_risk']} at risk."
    )


def _rest(found: dict[str, Any]) -> str:
    return f" Showing {found['shown']} of {found['total']}." if found["shown"] < found["total"] else ""


def _clock_time(moment: str) -> str:
    return moment[11:16]


async def _run(turn: Turn, name: str, **args: str | None) -> Any:
    return await turn.run(name, json.dumps({key: value for key, value in args.items() if value is not None}))
