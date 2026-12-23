"""Top 3 drivers: who is a candidate, the LLM ranking check, and the labelled fallback."""

import json
from collections.abc import Callable

import httpx
import pytest

from app.errors import Refused
from app.services.ai.suggestions import LatLng, RoadEta, RoadLeg, RoadTrips, check_ranking, suggest_drivers

PICKUP = (13.10, 80.25)


def roads_with(leg: Callable[[LatLng, LatLng], RoadLeg | None]) -> RoadEta:
    """All trips of one question, each measured with `leg`."""

    async def road_eta(drivers: list[LatLng], pickup: LatLng, dropoff: LatLng) -> RoadTrips:
        delivery = leg(pickup, dropoff)
        return RoadTrips(delivery and delivery.minutes, [leg(driver, pickup) for driver in drivers])

    return road_eta


def straight_leg(start: LatLng, end: LatLng) -> RoadLeg:
    """1 degree = 111 km, driven at 30 km/h."""
    metres = (abs(start.lat - end.lat) + abs(start.lng - end.lng)) * 111_000
    return RoadLeg(minutes=metres / 500, metres=metres)


straight_road = roads_with(straight_leg)


def ranking(*pairs: tuple[str, str]) -> dict:
    return {"ranking": [{"driver_id": driver_id, "reason": reason} for driver_id, reason in pairs]}


async def line_up(fleet, count: int) -> None:
    """D0001 is nearest to the pickup, then D0002, and so on."""
    for n in range(1, count + 1):
        await fleet.driver(f"D{n:04d}", PICKUP[0] + n * 0.001, PICKUP[1])


@pytest.mark.asyncio
async def test_rule_mode_is_nearest_by_road_and_never_calls_the_llm(pool, fake, fleet):
    await line_up(fleet, 4)

    def river(start: LatLng, end: LatLng) -> RoadLeg:
        """D0001 is close in a straight line but has to drive around."""
        leg = straight_leg(start, end)
        return RoadLeg(leg.minutes + 20, leg.metres + 9000) if start.lat == pytest.approx(13.101) else leg

    result = await suggest_drivers(pool, fake.client(), roads_with(river), await fleet.order(), "rule")
    assert (result.source, result.model) == ("rule", None) and fake.requests == []
    assert [(s.rank, s.driver_id) for s in result.suggestions] == [(1, "D0002"), (2, "D0003"), (3, "D0004")]
    best = result.suggestions[0]
    assert (best.eta_to_pickup_min, best.distance_to_pickup_m) == (0.4, 222)
    assert best.deadline_slack_min == pytest.approx(60 - 6.66 - 0.444, abs=0.1)
    assert best.reason == f"0.4 min by road to the pickup, {best.deadline_slack_min:g} min of slack."


@pytest.mark.asyncio
async def test_only_online_free_drivers_and_at_most_ten(pool, fake, fleet, reply_with):
    await line_up(fleet, 14)
    await fleet.driver("D0001", *PICKUP, status="busy")
    await fleet.driver("D0002", *PICKUP, status="offered")
    await fleet.driver("D0003", *PICKUP, seen_s_ago=11)
    fake.script(reply_with["json"](ranking(("D0013", "Good slack."), ("D0004", "Nearest."))))
    result = await suggest_drivers(pool, fake.client(), straight_road, await fleet.order(), "ai")
    sent = json.loads(fake.bodies()[0]["messages"][1]["content"])
    assert [c["driver_id"] for c in sent["candidates"]] == [f"D{n:04d}" for n in range(4, 14)]
    assert (result.source, result.model) == ("llm", "openai/gpt-oss-120b")
    assert [(s.rank, s.driver_id, s.reason) for s in result.suggestions] == [
        (1, "D0013", "Good slack."), (2, "D0004", "Nearest."),
        (3, "D0005", result.suggestions[2].reason),  # the AI named two; the nearest other driver fills the list
    ]


@pytest.mark.asyncio
async def test_a_paused_clock_keeps_drivers_online(pool, fake, fleet):
    await fleet.driver("D0001", *PICKUP, seen_s_ago=65)
    await fleet.driver("D0002", *PICKUP, seen_s_ago=80)
    order_id = await fleet.order()
    assert (await suggest_drivers(pool, fake.client(), straight_road, order_id, "rule")).suggestions == []
    await pool.execute("UPDATE sim_clock SET paused = true, updated_at = now() - interval '60 seconds'")
    result = await suggest_drivers(pool, fake.client(), straight_road, order_id, "rule")
    assert [s.driver_id for s in result.suggestions] == ["D0001"]


@pytest.mark.asyncio
async def test_features_count_waiting_orders_and_active_incidents(pool, fake, fleet, reply_with):
    await fleet.driver("D0001", *PICKUP)
    order_id = await fleet.order()
    await fleet.order()
    await fleet.order(pickup=(12.95, 80.24))  # far away
    await fleet.incident("D0005", *PICKUP, minutes=15)
    await fleet.incident("D0005", *PICKUP, minutes=0)  # already over
    fake.script(reply_with["json"](ranking(("D0001", "Only one."))))
    await suggest_drivers(pool, fake.client(), straight_road, order_id, "ai")
    [sent] = json.loads(fake.bodies()[0]["messages"][1]["content"])["candidates"]
    assert (sent["waiting_orders_within_2km"], sent["active_incidents_within_1km"]) == (1, 1)
    assert sent["zone_id"] == "Z-NORTH"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "reply",
    [
        ranking(("D0050", "Not a candidate.")),
        ranking(("D0001", "a"), ("D0001", "b")),
        ranking(("D0001", "a"), ("D0002", "b"), ("D0003", "c"), ("D0050", "Not a candidate.")),
        ranking(("D0001", "a"), ("D0002", "b"), ("D0003", "c"), ("D0001", "d")),
        {"ranking": []},
        {"ranking": [{"driver_id": "D0001"}]},
        ranking(("D0001", "a")) | {"note": "extra"},
        "just text",
    ],
)
async def test_a_bad_ranking_uses_the_labelled_rule(pool, fake, fleet, reply_with, reply):
    await line_up(fleet, 4)
    client = fake.client()
    order_id = await fleet.order()
    fake.script(reply_with["json"](reply), reply_with["json"](ranking(("D0002", "Fine."))))
    result = await suggest_drivers(pool, client, straight_road, order_id, "ai")
    assert (result.source, result.model) == ("rule_fallback", None)
    assert [s.driver_id for s in result.suggestions] == ["D0001", "D0002", "D0003"]
    # The bad reply was not cached, so the next try can succeed.
    assert (await suggest_drivers(pool, client, straight_road, order_id, "ai")).source == "llm"


@pytest.mark.asyncio
async def test_llm_down_or_no_key_uses_the_labelled_rule(pool, fake, fleet):
    await line_up(fleet, 1)
    order_id = await fleet.order(deadline_min=1)
    fake.script(httpx.Response(401), httpx.Response(401))
    for client in (fake.client(), fake.client({})):
        result = await suggest_drivers(pool, client, straight_road, order_id, "ai")
        assert result.source == "rule_fallback" and "min late" in result.suggestions[0].reason
    assert len(fake.requests) == 2


@pytest.mark.asyncio
async def test_same_situation_in_a_rerun_comes_from_the_cache(pool, fake, fleet, reply_with):
    await line_up(fleet, 2)
    client = fake.client()
    fake.script(reply_with["json"](ranking(("D0002", "Fine."))))
    first = await suggest_drivers(pool, client, straight_road, await fleet.order(), "ai")
    await pool.execute("DELETE FROM orders")
    second = await suggest_drivers(pool, client, straight_road, await fleet.order(), "ai")
    assert first.order_id != second.order_id and first.suggestions == second.suggestions
    assert len(fake.requests) == 1


@pytest.mark.asyncio
async def test_unknown_or_closed_order_and_no_road(pool, fake, fleet):
    client = fake.client()
    with pytest.raises(Refused, match="no order"):
        await suggest_drivers(pool, client, straight_road, "O99999", "ai")
    with pytest.raises(Refused, match="not waiting"):
        await suggest_drivers(pool, client, straight_road, await fleet.order("assigned", "D0001"), "ai")

    await fleet.driver("D0001", *PICKUP)
    result = await suggest_drivers(pool, client, roads_with(lambda start, end: None), await fleet.order(), "ai")
    assert (result.source, result.suggestions) == ("rule", [])


@pytest.mark.asyncio
async def test_model_names_the_one_that_really_answered(pool, fake, fleet, reply_with):
    """Groq is down, so Gemini ranks. The same answer from the cache still names Gemini."""
    await line_up(fleet, 1)
    client, order_id = fake.client(), await fleet.order()
    fake.script(httpx.Response(401), reply_with["json"](ranking(("D0001", "Fine."))))
    for _ in range(2):
        result = await suggest_drivers(pool, client, straight_road, order_id, "ai")
        assert (result.source, result.model) == ("llm", "gemini-3.5-flash-lite")
    assert fake.hosts() == ["groq", "gemini"]


@pytest.mark.asyncio
async def test_the_first_three_count_when_the_ai_ranks_every_driver(pool, fake, fleet, reply_with):
    """Gemini does this although it is asked for 3."""
    await line_up(fleet, 4)
    fake.script(reply_with["json"](ranking(("D0004", "a"), ("D0002", "b"), ("D0001", "c"), ("D0003", "d"))))
    result = await suggest_drivers(pool, fake.client(), straight_road, await fleet.order(), "ai")
    assert (result.source, [s.driver_id for s in result.suggestions]) == ("llm", ["D0004", "D0002", "D0001"])


def test_reason_may_name_another_candidate():
    text = json.dumps(ranking(("D0001", "Closer than D0002.")))
    assert check_ranking(text, {"D0001", "D0002"}).ranking[0].driver_id == "D0001"


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["Shortest distance to the pickup.", "x" * 141, "  ", "Better than D0044."])
async def test_a_bad_reason_is_replaced_but_the_ai_rank_stays(pool, fake, fleet, reply_with, bad):
    await line_up(fleet, 3)
    fake.script(reply_with["json"](ranking(("D0003", bad), ("D0001", "Closest."))))
    result = await suggest_drivers(pool, fake.client(), straight_road, await fleet.order(), "ai")
    assert (result.source, [s.driver_id for s in result.suggestions]) == ("llm", ["D0003", "D0001", "D0002"])
    assert "by road to the pickup" in result.suggestions[0].reason and result.suggestions[1].reason == "Closest."
