"""Order flow, distance_m, lockstep and pausing, all against the dry-run stand-in backend."""
import asyncio
import dataclasses
import io

import pytest
from conftest import gps_batches, lines, make_scenario, new_sim, run_dry

from sim.backend import BackendError, BackendUnavailable
from sim.dryrun import DryRunBackend
from sim.engine import AI_TRIES, Simulation


def two_node_scenario(net, **overrides):
    a, b, c = net.node_ids[100], net.node_ids[1500], net.node_ids[2600]
    pt = lambda n: {"lat": net.coords[n][0], "lng": net.coords[n][1]}  # noqa: E731
    base = dict(
        drivers=[{"id": "D0001", **pt(a)}, {"id": "D0002", **pt(net.node_ids[2000])}],
        idle="park", lockstep=True, dispatch="rule", duration_min=240, noise={},
        orders=[{"ref": "t-01", "at_min": 1, "pickup": pt(b), "dropoff": pt(c), "deadline_min": 200}],
    )
    return make_scenario(**{**base, **overrides}), (a, b, c)


def rest(all_lines, suffix):
    return [m for m in all_lines if m["channel"] == "rest" and m["path"].endswith(suffix)]


def test_order_lifecycle_goes_create_assign_accept_pickup_deliver_in_order(net):
    scenario, _ = two_node_scenario(net)
    out = run_dry(net, scenario)
    paths = [m["path"].rsplit("/", 1)[1] for m in out if m["channel"] == "rest" and m["path"] != "/api/admin/reset"]
    assert paths == ["orders", "suggestions", "assign", "accept", "pickup", "deliver"]


def test_distance_m_is_the_sum_of_the_road_route_legs(net):
    scenario, (driver_node, pickup, dropoff) = two_node_scenario(net)
    out = run_dry(net, scenario)
    assigned = rest(out, "/assign")[0]["body"]["driver_id"]
    start = {"D0001": driver_node, "D0002": net.node_ids[2000]}[assigned]
    expected = net.road_length_m(start, pickup) + net.road_length_m(pickup, dropoff)
    sent = rest(out, "/deliver")[0]["body"]["distance_m"]
    assert abs(sent - expected) < 0.2  # rounded to 0.1 m once
    assert sent > 0


def test_run_stops_early_when_all_scenario_orders_are_delivered(net):
    scenario, _ = two_node_scenario(net)
    ticks = {m["tick"] for m in run_dry(net, scenario)}
    assert max(ticks) < 240 * 60 / 10 - 1


def test_nearest_driver_rule_picks_the_closer_driver(net):
    scenario, (driver_node, pickup, _) = two_node_scenario(net)
    out = run_dry(net, scenario)
    chosen = rest(out, "/assign")[0]["body"]["driver_id"]
    far = net.road_length_m(driver_node, pickup), net.road_length_m(net.node_ids[2000], pickup)
    assert chosen == ("D0001" if far[0] <= far[1] else "D0002")


def test_orders_are_created_at_their_minute_with_a_scenario_ref(net):
    scenario, _ = two_node_scenario(net, orders=[
        {"ref": "t-01", "at_min": 2, "pickup": {"lat": 13.05, "lng": 80.25}, "dropoff": {"lat": 13.06, "lng": 80.26}, "deadline_min": 60}],
        dispatch="none", lockstep=False, duration_min=5)
    created = rest(run_dry(net, scenario), "/orders")
    assert len(created) == 1 and created[0]["body"]["scenario_ref"] == "t-01"
    assert created[0]["tick"] == 12 and created[0]["body"]["deadline"] == "2026-12-23T10:00:00+05:30"


def test_rejecting_driver_sends_reject_and_order_goes_back_to_waiting(net):
    scenario, _ = two_node_scenario(net, driver_behaviour={"auto_accept": True, "accept_delay_s": [1, 2], "reject_rate": 1.0},
                                    duration_min=3)
    out = run_dry(net, scenario)
    assert rest(out, "/reject") and not rest(out, "/accept")
    assert len(rest(out, "/assign")) >= 2  # offered again after the reject


def test_lockstep_wraps_each_tick_in_paused_then_unpaused_clock_messages(net):
    scenario, _ = two_node_scenario(net, duration_min=10)
    out = run_dry(net, scenario)
    state = None
    for m in out:
        if m["channel"] == "ws" and m["msg"]["type"] == "clock":
            state = m["msg"]["paused"]
        elif m["channel"] == "rest" and m["path"] != "/api/admin/reset":
            assert state is True, "backend calls must happen while the clock is paused"
        elif m["channel"] == "ws" and m["msg"]["type"] == "gps_batch":
            assert state is False


def test_pause_stops_the_clock_until_resume(net):
    sim, out = new_sim(net, make_scenario(duration_min=2, noise={}))
    sim.pause()

    async def scenario():
        task = asyncio.create_task(sim.run())
        await asyncio.sleep(0.05)
        assert not gps_batches(lines(out)), "no GPS while paused"
        assert any(m["msg"].get("paused") for m in lines(out) if m["channel"] == "ws")
        sim.resume()
        await task

    asyncio.run(scenario())
    assert gps_batches(lines(out))


def test_wandering_drivers_pick_up_mid_route_and_still_deliver_everything(net):
    """Non-lockstep, background calls, drivers accept while driving somewhere else."""
    from pathlib import Path

    from sim.scenario import load
    path = Path(__file__).resolve().parents[1] / "scenarios" / "normal_shift.json"
    out = run_dry(net, load(path).with_overrides(dispatch="rule"))
    delivers = rest(out, "/deliver")
    assert len(delivers) == 36
    by_order = {m["path"].split("/")[3]: m["body"]["distance_m"] for m in delivers}
    created = {f"O{i + 1:05d}": m["body"] for i, m in enumerate(rest(out, "/orders"))}
    for order_id, distance in by_order.items():
        trip = net.road_length_m(net.nearest_node((created[order_id]["pickup"]["lat"], created[order_id]["pickup"]["lng"])),
                                 net.nearest_node((created[order_id]["dropoff"]["lat"], created[order_id]["dropoff"]["lng"])))
        assert distance >= trip - 0.2  # the drive to the pickup comes on top of the trip


def test_a_shift_run_by_people_lasts_its_full_length_even_when_no_order_is_open(net):
    order = {"ref": "x", "at_min": 0, "pickup": {"lat": 13.05, "lng": 80.25}, "dropoff": {"lat": 13.06, "lng": 80.25}, "deadline_min": 60}
    sim, _ = new_sim(net, make_scenario(orders=[order], dispatch="none", duration_min=5))
    sim.orders[0].status = "failed"
    assert asyncio.run(sim.run())["ticks"] == sim.total_ticks


def test_keep_running_goes_on_after_the_last_order_and_the_planned_end(net):
    order = {"ref": "x", "at_min": 0, "pickup": {"lat": 13.05, "lng": 80.25}, "dropoff": {"lat": 13.06, "lng": 80.25}, "deadline_min": 60}
    scenario = make_scenario(orders=[order], dispatch="rule", duration_min=1, noise={})
    out = io.StringIO()
    sim = Simulation(scenario, net, DryRunBackend(net, out), pace=False, keep_running=True)

    async def run_past_the_end():
        task = asyncio.create_task(sim.run())
        async with asyncio.timeout(20):
            while len(gps_batches(lines(out))) < 10 * sim.total_ticks or sim.orders[0].status != "delivered":
                await asyncio.sleep(0.05)
        assert not task.done()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    asyncio.run(run_past_the_end())
    last = gps_batches(lines(out))[-1]
    assert len(last["points"]) == 6  # every driver still drives


@pytest.mark.parametrize("action", ["accept", "pickup", "deliver"])
def test_a_step_that_was_saved_but_whose_reply_was_lost_goes_on(net, action):
    scenario, _ = two_node_scenario(net, lockstep=False)
    sim, out = new_sim(net, scenario)
    real, lost = sim.backend.order_action, []

    async def lose_the_first_reply(order_id, name, body):
        answer = await real(order_id, name, body)
        if name == action and not lost:
            lost.append(name)
            raise BackendUnavailable("gone")
        return answer

    sim.backend.order_action = lose_the_first_reply
    summary = asyncio.run(sim.run())
    assert lost == [action] and summary["orders_delivered"] == 1


@pytest.mark.parametrize("action", ["accept", "pickup", "deliver"])
@pytest.mark.parametrize("problem", [BackendUnavailable("gone"), BackendError(503, "database_unavailable", "")])
def test_an_arrival_the_backend_did_not_hear_is_reported_again(net, action, problem):
    scenario, _ = two_node_scenario(net, lockstep=False)
    sim, out = new_sim(net, scenario)
    real, failures = sim.backend.order_action, []

    async def lose_the_first_two(order_id, name, body):
        if name == action and len(failures) < 2:
            failures.append(name)
            raise problem
        return await real(order_id, name, body)

    sim.backend.order_action = lose_the_first_two
    summary = asyncio.run(sim.run())
    assert len(failures) == 2 and summary["orders_delivered"] == 1


def test_the_summary_says_who_ranked_the_driver_of_every_order(net):
    scenario, _ = two_node_scenario(net)
    sim = Simulation(scenario, net, DryRunBackend(net, io.StringIO()), pace=False)
    summary = asyncio.run(sim.run())
    done = summary["delivered"][0]
    keys = ("ref", "order_id", "driver_id", "source", "model")
    assert [{key: d[key] for key in keys} for d in summary["decisions"]] == [
        {"ref": "t-01", "order_id": done["order_id"], "driver_id": done["driver_id"], "source": "rule", "model": None}]


def test_the_summary_counts_the_points_that_were_sent(net):
    scenario = make_scenario(duration_min=5, noise={"drop_rate": 0.2, "bad_reading_rate": 0, "bad_reading_m": [20, 80]})
    sim, out = new_sim(net, scenario)
    summary = asyncio.run(sim.run())
    assert summary["points_sent"] == sum(len(batch["points"]) for batch in gps_batches(lines(out))) > 0


def test_in_lockstep_an_offer_is_accepted_before_the_next_order_is_ranked(net):
    """Ranking can take minutes when the AI quota is used up, and an offer lives only 30 real seconds."""
    scenario, _ = two_node_scenario(net)
    first = scenario.orders[0]
    scenario = dataclasses.replace(scenario, orders=[first, dataclasses.replace(first, ref="t-02")])
    steps = [m["path"].rsplit("/", 1)[1] for m in run_dry(net, scenario) if m["channel"] == "rest"]
    steps = [step for step in steps if step in ("suggestions", "assign", "accept")]
    assert steps == ["suggestions", "assign", "accept"] * 2


class SlowAI(DryRunBackend):
    """The AI does not answer the first `failures` times. Then it prefers the driver the rule puts second."""

    failures = 0

    async def suggestions(self, order_id: str, mode: str) -> dict:
        reply = await super().suggestions(order_id, mode)
        if mode == "rule":
            return reply
        self.failures -= 1
        if self.failures >= 0:
            return {**reply, "source": "rule_fallback", "model": None}
        return {**reply, "source": "llm", "model": "m", "suggestions": reply["suggestions"][::-1]}


def _ai_decision(net, failures, monkeypatch):
    monkeypatch.setattr("sim.engine.AI_RETRY_S", 0)
    scenario, _ = two_node_scenario(net, dispatch="ai")
    backend = SlowAI(net, io.StringIO())
    backend.failures = failures
    [decision] = asyncio.run(Simulation(scenario, net, backend, pace=False).run())["decisions"]
    return decision


def test_a_decision_says_how_many_drivers_were_free_and_who_was_nearest(net, monkeypatch):
    decision = _ai_decision(net, 0, monkeypatch)
    assert (decision["free_drivers"], decision["not_nearest"], decision["source"]) == (2, True, "llm")
    assert decision["driver_id"] == decision["chosen"]["driver_id"] != decision["nearest"]["driver_id"]


def test_the_ai_is_asked_again_before_the_rule_may_choose(net, monkeypatch):
    assert _ai_decision(net, AI_TRIES - 1, monkeypatch)["source"] == "llm"
    assert _ai_decision(net, AI_TRIES, monkeypatch)["source"] == "rule_fallback"
