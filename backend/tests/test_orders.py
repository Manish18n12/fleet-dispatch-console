"""The life of an order: every allowed step works, every other jump is refused and changes nothing."""

import asyncio
from typing import Any

import pytest

from tests.order_helpers import DROPOFF, PICKUP, Api, sim

pytestmark = pytest.mark.asyncio


async def test_the_normal_life_of_an_order(api: Api) -> None:
    order_id = await api.new_order()
    offered = (await api.assign(order_id, "D0001")).json()
    assert offered["order"]["offer"] == {k: offered[k] for k in ("assignment_id", "expires_at")}
    accepted = (await api.step("accept", order_id)).json()
    assert accepted["offer"] is None and accepted["eta"] > sim(0)
    picked_up = (await api.step("pickup", order_id, minutes=0.5)).json()
    assert (picked_up["status"], picked_up["picked_up_sim"]) == ("picked_up", sim(0.5))
    delivered = (await api.step("deliver", order_id, minutes=1)).json()
    assert (delivered["status"], delivered["delivered_sim"], delivered["distance_m"]) == ("delivered", sim(1), 4200)
    assert await api.state(order_id) == ("delivered", "D0001", "free")
    assert await api.events() == [f"order.{e}" for e in ("created", "assigned", "accepted", "picked_up", "delivered")]


STEPS = ("assign", "accept", "reject", "pickup", "deliver", "cancel")
ALLOWED = {
    "created": {"assign", "cancel"}, "offered": {"accept", "reject"}, "assigned": {"pickup"},
    "picked_up": {"deliver"}, "delivered": set(), "cancelled": set(),
}


@pytest.mark.parametrize(("status", "step"), [(s, a) for s in ALLOWED for a in STEPS if a not in ALLOWED[s]])
async def test_every_jump_that_is_not_allowed_is_refused_and_changes_nothing(api: Api, status: str, step: str) -> None:
    order_id = await api.order_in(status)
    before = await api.db.fetchrow("SELECT * FROM orders"), await api.driver_status("D0001"), await api.events()

    if step == "assign":
        response = await api.assign(order_id, "D0002")  # a free driver, so only the order can be the reason
    elif step == "cancel":
        response = await api.post(f"/{order_id}/cancel")
    else:
        response = await api.step(step, order_id)

    assert response.status_code == 409 and response.json()["error"]["message"]
    assert (await api.db.fetchrow("SELECT * FROM orders"), await api.driver_status("D0001"), await api.events()) == before
    assert await api.driver_status("D0002") == "free"


@pytest.mark.parametrize(("status", "step"), [("offered", "accept"), ("offered", "reject"), ("assigned", "pickup"), ("picked_up", "deliver")])
async def test_another_driver_cannot_do_the_step(api: Api, status: str, step: str) -> None:
    order_id = await api.order_in(status)
    assert (await api.step(step, order_id, "D0002")).status_code == 409
    assert await api.driver_status("D0002") == "free"


async def test_reject_gives_the_order_back_and_names_the_driver_in_the_event(api: Api) -> None:
    order_id = await api.order_in("offered")
    back = (await api.step("reject", order_id)).json()
    assert (back["status"], back["driver_id"], back["eta"], back["offer"]) == ("created", None, None, None)
    assert await api.driver_status("D0001") == "free"
    payload = await api.db.fetchval("SELECT payload->>'previous_driver_id' FROM events WHERE type = 'order.rejected'")
    assert payload == "D0001"
    assert (await api.assign(order_id, "D0001")).status_code == 200  # and it can be offered again


async def test_an_offer_nobody_answers_ends_by_itself(api: Api) -> None:
    order_id = await api.order_in("offered")
    seconds = await api.db.fetchval("SELECT extract(epoch FROM expires_at - offered_at) FROM assignments")
    assert seconds == 30
    await api.db.execute("UPDATE assignments SET expires_at = now()")
    async with asyncio.timeout(5):  # the server's own background job must do it
        while (await api.state(order_id))[0] != "created":
            await asyncio.sleep(0.05)
    assert await api.state(order_id) == ("created", None, "free")
    assert (await api.events())[-1] == "order.offer_expired"
    late = await api.step("accept", order_id)
    assert (late.status_code, late.json()["error"]["code"]) == (409, "offer_expired")


async def test_an_offline_driver_cannot_get_an_order(api: Api) -> None:
    order_id = await api.new_order()
    await api.db.execute("UPDATE drivers SET last_seen = now() - interval '11 seconds' WHERE id = 'D0001'")
    response = await api.assign(order_id, "D0001")
    assert (response.status_code, response.json()["error"]["code"]) == (409, "driver_offline")
    assert await api.state(order_id) == ("created", None, "free")


@pytest.mark.parametrize(("order_id", "driver_id", "code"), [("O99999", "D0001", "order_not_found"), (None, "D9999", "driver_not_found")])
async def test_unknown_ids_are_404(api: Api, order_id: str | None, driver_id: str, code: str) -> None:
    response = await api.assign(order_id or await api.new_order(), driver_id)
    assert (response.status_code, response.json()["error"]["code"]) == (404, code)


@pytest.mark.parametrize(("change", "code"), [
    ({"deadline": sim(0)}, "deadline_passed"), ({"deadline": sim(-5)}, "deadline_passed"),
    ({"deadline": "2026-12-23T10:00:00"}, "invalid_request"), ({"pickup": {"lat": 95, "lng": 80}}, "invalid_request"),
    ({"pickup": {"lat": 13.05, "lng": 80.40}}, "not_near_a_road"), ({"dropoff": {"lat": 0, "lng": 0}}, "not_near_a_road"),
    ({"scenario_ref": "a'; DROP TABLE orders; --"}, "invalid_request"), ({"dropoff": None}, "invalid_request"),
])
async def test_a_bad_order_is_refused_with_a_reason(api: Api, change: dict[str, Any], code: str) -> None:
    response = await api.post("", {"pickup": PICKUP, "dropoff": DROPOFF, "deadline": sim(60), **change})
    assert (response.status_code, response.json()["error"]["code"]) == (422, code)
    assert await api.db.fetchval("SELECT count(*) FROM orders") == 0


async def test_a_scenario_order_is_created_once(api: Api) -> None:
    await api.new_order(scenario_ref="ns-01")
    response = await api.post("", {"pickup": PICKUP, "dropoff": DROPOFF, "deadline": sim(60), "scenario_ref": "ns-01"})
    assert (response.status_code, response.json()["error"]["code"]) == (409, "scenario_ref_used")


async def test_list_orders_by_status(api: Api) -> None:
    waiting, cancelled = await api.order_in("created"), await api.order_in("cancelled")
    assert [o["id"] for o in (await api.http.get("/api/orders")).json()] == [waiting, cancelled]
    assert [o["id"] for o in (await api.http.get("/api/orders?status=created")).json()] == [waiting]
    assert (await api.http.get("/api/orders?status=lost")).status_code == 422


async def test_an_order_has_road_names_a_zone_and_no_eta_yet(api: Api) -> None:
    order = (await api.post("", {"pickup": PICKUP, "dropoff": DROPOFF, "deadline": sim(60)})).json()
    assert order["pickup_label"] and order["dropoff_label"] and order["pickup_label"] != order["dropoff_label"]
    assert (order["zone_id"], order["eta"], order["at_risk"]) == ("Z-CENTRAL", None, False)


async def test_an_order_without_a_driver_is_at_risk_only_after_its_deadline(api: Api) -> None:
    order_id = await api.new_order(deadline=sim(30))
    for minutes, at_risk in ((30, False), (31, True)):
        await api.db.execute("UPDATE sim_clock SET sim_now = $1::text::timestamptz", sim(minutes))
        assert (await api.http.get("/api/orders")).json()[0]["at_risk"] is at_risk
    await api.post(f"/{order_id}/cancel")
    assert (await api.http.get("/api/orders")).json()[0]["at_risk"] is False


@pytest.mark.parametrize("minutes", [-1, 600])
async def test_a_pickup_time_before_the_order_or_far_in_the_future_is_refused(api: Api, minutes: float) -> None:
    order_id = await api.order_in("assigned")
    response = await api.step("pickup", order_id, minutes=minutes)
    assert (response.status_code, response.json()["error"]["code"]) == (422, "bad_sim_ts")
    assert await api.state(order_id) == ("assigned", "D0001", "busy")
