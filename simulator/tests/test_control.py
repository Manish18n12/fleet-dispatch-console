"""A human taking over a driver: no more GPS from the simulator (CONTRACTS.md §4.1)."""
import asyncio

from sim.geo import haversine_m

from conftest import gps_batches, lines, make_scenario, new_sim


def drivers_in_batches(out_lines, from_tick: int) -> set[str]:
    return {p["driver_id"] for m in out_lines if m["tick"] >= from_tick and m["channel"] == "ws"
            and m["msg"]["type"] == "gps_batch" for p in m["msg"]["points"]}


async def run_ticks(sim, first: int, last: int) -> None:
    for tick in range(first, last):
        await sim.step(tick)


def test_taken_over_driver_sends_no_gps_and_resumes_from_the_given_loc(net):
    sim, out = new_sim(net, make_scenario(noise={}, duration_min=10))
    asyncio.run(sim.backend.start(sim.reset_body()))
    asyncio.run(run_ticks(sim, 0, 5))
    assert "D0002" in drivers_in_batches(lines(out), 0)

    sim.apply_messages([{"type": "control", "driver_id": "D0002", "controller": "human", "loc": {"lat": 13.0, "lng": 80.2}}], 50)
    asyncio.run(run_ticks(sim, 5, 15))
    assert "D0002" not in drivers_in_batches(lines(out), 5)
    assert "D0001" in drivers_in_batches(lines(out), 5)

    loc = {"lat": 13.05, "lng": 80.25}
    sim.apply_messages([{"type": "control", "driver_id": "D0002", "controller": "sim", "loc": loc}], 150)
    asyncio.run(run_ticks(sim, 15, 17))
    first = next(p for m in lines(out) if m["tick"] >= 15 and m["channel"] == "ws" and m["msg"]["type"] == "gps_batch"
                 for p in m["msg"]["points"] if p["driver_id"] == "D0002")
    assert haversine_m((first["lat"], first["lng"]), (loc["lat"], loc["lng"])) < 50


def test_takeover_forgets_the_simulators_own_offer(net):
    sim, _ = new_sim(net, make_scenario(noise={}))
    asyncio.run(sim.backend.start(sim.reset_body()))
    pickup = {"lat": 13.05, "lng": 80.25}
    sim.apply_messages([{"type": "offer", "order_id": "O00001", "driver_id": "D0001", "pickup": pickup, "dropoff": pickup}], 0)
    assert sim.drivers["D0001"].offer is not None
    sim.apply_messages([{"type": "control", "driver_id": "D0001", "controller": "human", "loc": pickup}], 0)
    assert sim.drivers["D0001"].offer is None and not sim.drivers["D0001"].sends_gps


def test_offer_closed_clears_the_offer(net):
    sim, _ = new_sim(net, make_scenario(noise={}))
    asyncio.run(sim.backend.start(sim.reset_body()))
    pickup = {"lat": 13.05, "lng": 80.25}
    sim.apply_messages([{"type": "offer", "order_id": "O00001", "driver_id": "D0001", "pickup": pickup, "dropoff": pickup}], 0)
    sim.apply_messages([{"type": "offer_closed", "order_id": "O00001", "driver_id": "D0001", "result": "expired"}], 0)
    assert sim.drivers["D0001"].is_free


def test_a_second_copy_of_the_same_offer_is_ignored(net):
    sim, _ = new_sim(net, make_scenario(noise={}))
    asyncio.run(sim.backend.start(sim.reset_body()))
    pickup = {"lat": 13.05, "lng": 80.25}
    offer = {"type": "offer", "order_id": "O00001", "driver_id": "D0001", "pickup": pickup, "dropoff": pickup}
    sim.apply_messages([offer], 0)
    first = sim.drivers["D0001"].offer
    sim.apply_messages([offer], 100)
    assert sim.drivers["D0001"].offer is first


def test_control_sim_for_a_driver_nobody_took_over_changes_nothing(net):
    """The server can say it twice; a driver on a job must not drop that job."""
    sim, _ = new_sim(net, make_scenario(noise={}, duration_min=1))
    driver = sim.drivers["D0001"]
    asyncio.run(sim.backend.start(sim.reset_body()))
    asyncio.run(run_ticks(sim, 0, 3))
    cursor = driver.cursor
    sim.apply_messages([{"type": "control", "driver_id": "D0001", "controller": "sim", "loc": {"lat": 13.0, "lng": 80.2}}], 0)
    assert driver.cursor is cursor and not driver.human
