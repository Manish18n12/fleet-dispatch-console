"""Voice note to incident: strict check of the LLM reply, the keyword rule, and the affected orders."""

import httpx
import pytest

from app.services.ai.incidents import AffectedOrder, extract_incident, find_affected_orders

NOTE = "Stuck in heavy traffic near Anna Salai flyover, about 20 minutes delay"
GOOD = {"type": "traffic", "location_text": "Anna Salai flyover", "expected_delay_min": 20}


@pytest.mark.asyncio
async def test_a_good_reply_is_used(fake, reply_with):
    fake.script(reply_with["json"](GOOD))
    found = await extract_incident(fake.client(), NOTE)
    assert found.model_dump() == GOOD | {"source": "llm"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        {"type": "alien_attack"},
        {"expected_delay_min": 241},
        {"expected_delay_min": -1},
        {"expected_delay_min": "20"},
        {"expected_delay_min": True},
        {"expected_delay_min": float("nan")},
        {"location_text": ""},
        {"location_text": "x" * 201},
        {"location_text": "Anna Salai \x00"},  # Postgres could not save it
        {"driver_id": "D0001"},
    ],
)
async def test_a_bad_reply_uses_the_rule_and_is_not_cached(fake, reply_with, change):
    client = fake.client()
    fake.script(reply_with["json"](GOOD | change), reply_with["json"](GOOD))
    found = await extract_incident(client, NOTE)
    assert found.model_dump() == GOOD | {"source": "rule"}
    assert (await extract_incident(client, NOTE)).source == "llm"


@pytest.mark.asyncio
async def test_timeout_or_no_key_uses_the_rule(fake):
    fake.script(*[httpx.ReadTimeout("slow")] * 4)
    assert (await extract_incident(fake.client(), NOTE)).source == "rule"
    assert (await extract_incident(fake.client({}), NOTE)).source == "rule"
    assert len(fake.requests) == 4


@pytest.mark.asyncio
async def test_a_place_the_driver_never_said_is_dropped(fake, reply_with):
    fake.script(reply_with["json"](GOOD | {"location_text": "Marina Beach"}))
    found = await extract_incident(fake.client(), NOTE)
    assert (found.source, found.location_text) == ("llm", None)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("note", "kind", "place", "minutes"),
    [
        ("Accident at Guindy, heavy traffic, 10 to 15 minutes", "accident", "Guindy", 15),
        ("my bike has a puncture", "vehicle_issue", None, 30),
        ("road is closed near the central station so one hour and 30 minutes", "road_closed", "central station", 90),
        ("waterlogging on mount road, half an hour", "weather", "mount road", 30),
        ("customer not answering, waiting twenty five minutes", "customer", None, 25),
        ("I will not be on time, traffic jam started 5 minutes ago", "traffic", None, 15),
        ("traffic but no delay", "traffic", None, 0),
        ("traffic for 9 hours", "traffic", None, 240),
        ("something happened", "other", None, 10),
        ("\u0b9f\u0bbf\u0bb0\u0bbe\u0b83\u0baa\u0bbf\u0b95\u0bcd", "other", None, 10),
    ],
)
async def test_keyword_rule(fake, note, kind, place, minutes):
    found = await extract_incident(fake.client({}), note)
    assert (found.type, found.location_text, found.expected_delay_min, found.source) == (kind, place, minutes, "rule")


@pytest.mark.asyncio
@pytest.mark.parametrize("note", ["", "   ", "x" * 1001])
async def test_note_length_is_checked(fake, note):
    with pytest.raises(ValueError):
        await extract_incident(fake.client(), note)


async def set_route(pool, driver_id: str, lng: float) -> None:
    await pool.execute(
        "UPDATE drivers SET route = ST_SetSRID(ST_MakeLine(ST_MakePoint($2, 13.05), ST_MakePoint($2, 13.12)), 4326)::geography"
        " WHERE id = $1",
        driver_id, lng,
    )


@pytest.mark.asyncio
async def test_affected_orders_follow_the_contract(pool, fleet):
    """The incident is at lng 80.25. 0.004 degrees is about 430 m there, 0.006 is about 650 m."""
    own = await fleet.order("picked_up", "D0009")
    near = await fleet.order("assigned", "D0002")
    await fleet.order("assigned", "D0003")
    await fleet.order("assigned", "D0004")  # has no route
    await fleet.order("delivered", "D0005")
    await fleet.order("created")
    for driver_id, lng in (("D0002", 80.254), ("D0003", 80.256), ("D0005", 80.25), ("D0009", 80.20)):
        await fleet.driver(driver_id, 13.05, lng)  # at the start of the route
        await set_route(pool, driver_id, lng)
    async with pool.acquire() as conn:
        assert await find_affected_orders(conn, "D0009", own, True, 13.10, 80.25) == [
            AffectedOrder(near, "D0002"), AffectedOrder(own, "D0009"),
        ]
        assert await find_affected_orders(conn, "D0009", own, False, 13.10, 80.25) == [AffectedOrder(own, "D0009")]
        assert await find_affected_orders(conn, "D0010", None, False, 13.10, 80.25) == []
        # The order went to another driver after the note: this driver's puncture is not their problem.
        assert await find_affected_orders(conn, "D0009", near, False, 13.10, 80.25) == []


@pytest.mark.asyncio
async def test_a_driver_who_is_past_the_place_is_not_delayed(pool, fleet):
    """The route goes north past the incident at lat 13.10. 0.008 degrees is about 890 m, 0.003 about 330 m."""
    order_id = await fleet.order("picked_up", "D0002")
    await set_route(pool, "D0002", 80.25)
    async with pool.acquire() as conn:
        for lat, expected in ((13.06, [order_id]), (13.103, [order_id]), (13.108, []), (13.12, [])):
            await fleet.driver("D0002", lat, 80.25)
            found = await find_affected_orders(conn, "D0009", None, True, 13.10, 80.25)
            assert [order.order_id for order in found] == expected, lat
