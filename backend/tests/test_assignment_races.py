"""Only one may win: the brief's 20-request test, and the other races around an assignment."""

import asyncio
from collections import Counter

import pytest

from app.services.assignment import expire_offers
from tests.order_helpers import Api, while_locked

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def no_background_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.main.EXPIRE_OFFERS_EVERY_S", 3600)  # these tests decide when the timeout runs


async def test_20_orders_for_one_driver_at_the_same_time_exactly_one_wins(api: Api) -> None:
    orders = [await api.new_order() for _ in range(20)]

    responses = await asyncio.gather(*(api.assign(order_id, "D0001") for order_id in orders))

    assert Counter(r.status_code for r in responses) == {200: 1, 409: 19}
    assert {r.json()["error"]["code"] for r in responses if r.status_code == 409} == {"driver_not_free"}
    [winner] = [order_id for order_id, r in zip(orders, responses, strict=True) if r.status_code == 200]
    assert await api.state(winner) == ("assigned", "D0001", "offered")
    waiting = await api.db.fetch("SELECT id FROM orders WHERE status = 'created' AND driver_id IS NULL AND eta IS NULL")
    assert {row["id"] for row in waiting} == set(orders) - {winner}  # 19 orders are untouched
    assert await api.db.fetchval("SELECT count(*) FROM assignments") == 1
    assert (await api.events()).count("order.assigned") == 1


async def test_20_drivers_for_one_order_at_the_same_time_exactly_one_wins(api: Api) -> None:
    order_id = await api.new_order()
    drivers = [f"D{n:04d}" for n in range(1, 21)]

    responses = await asyncio.gather(*(api.assign(order_id, driver_id) for driver_id in drivers))

    assert Counter(r.status_code for r in responses) == {200: 1, 409: 19}
    assert {r.json()["error"]["code"] for r in responses if r.status_code == 409} == {"order_not_open"}
    [winner] = [driver_id for driver_id, r in zip(drivers, responses, strict=True) if r.status_code == 200]
    assert await api.state(order_id, winner) == ("assigned", winner, "offered")
    # The 19 losers were set to "offered" for a moment inside their transaction. The rollback must have undone it.
    assert await api.db.fetchval("SELECT count(*) FROM drivers WHERE status = 'offered'") == 1
    assert await api.db.fetchval("SELECT count(*) FROM assignments") == 1


@pytest.mark.parametrize("first", ["accept", "timeout"])
async def test_accept_and_timeout_at_the_same_moment_only_one_wins(api: Api, first: str) -> None:
    """Accept starts within the 30 seconds, the timeout after them, and both wait for the same row. First in line wins."""
    order_id = await api.new_order()
    await api.assign(order_id, "D0001")

    async def accept() -> int:
        return (await api.step("accept", order_id)).status_code

    async def timeout() -> int:
        await api.db.execute("UPDATE assignments SET expires_at = now()")  # the 30 seconds end here
        async with api.db.acquire() as conn:
            return len(await expire_offers(conn))

    if first == "accept":
        accepted, expired = await while_locked(api.db, "D0001", accept, timeout)
        assert (accepted, expired) == (200, 0)
        assert await api.state(order_id) == ("assigned", "D0001", "busy")
    else:
        expired, accepted = await while_locked(api.db, "D0001", timeout, accept)
        assert (accepted, expired) == (409, 1)
        assert await api.state(order_id) == ("created", None, "free")
    assert await api.db.fetchval("SELECT count(*) FROM assignments WHERE result = 'pending'") == 0


async def test_accept_and_timeout_race_many_times_and_the_state_always_fits(api: Api) -> None:
    """No helper lock here: 20 offers end just as they are accepted, and the winner may be different each time."""
    drivers = [f"D{n:04d}" for n in range(1, 21)]
    orders = [await api.new_order() for _ in drivers]
    for order_id, driver_id in zip(orders, drivers, strict=True):
        await api.assign(order_id, driver_id)
    await api.db.execute("UPDATE assignments SET expires_at = now() + interval '40 milliseconds'")

    async def timeouts() -> int:
        ended = 0
        async with api.db.acquire() as conn:
            for _ in range(40):
                ended += len(await expire_offers(conn))
                await asyncio.sleep(0.005)
        return ended

    async def accept_after(delay_s: float, order_id: str, driver_id: str) -> int:
        await asyncio.sleep(delay_s)
        return (await api.step("accept", order_id, driver_id)).status_code

    ended, *answers = await asyncio.gather(
        timeouts(), *(accept_after(n * 0.004, *pair) for n, pair in enumerate(zip(orders, drivers, strict=True)))
    )
    assert answers.count(200) + ended == 20 and set(answers) <= {200, 409}
    for order_id, driver_id, answer in zip(orders, drivers, answers, strict=True):
        expected = ("assigned", driver_id, "busy") if answer == 200 else ("created", None, "free")
        assert await api.state(order_id, driver_id) == expected


async def test_two_taps_on_accept_count_once(api: Api) -> None:
    order_id = await api.order_in("offered")
    answers = await asyncio.gather(*(api.step("accept", order_id) for _ in range(5)))
    assert Counter(a.status_code for a in answers) == {200: 1, 409: 4}
    assert (await api.events()).count("order.accepted") == 1


async def test_the_database_refuses_a_second_active_order_even_if_the_code_does_not(api: Api) -> None:
    await api.order_in("assigned")
    second = await api.new_order()
    await api.db.execute("UPDATE drivers SET status = 'free' WHERE id = 'D0001'")  # what a bug could do
    response = await api.assign(second, "D0001")
    assert (response.status_code, response.json()["error"]["code"]) == (409, "driver_not_free")
    assert await api.state(second) == ("created", None, "free")
