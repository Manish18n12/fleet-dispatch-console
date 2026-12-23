import random
from datetime import datetime

from sim.geo import haversine_m
from sim.noise import read_gps
from sim.scenario import Noise

from conftest import gps_batches, make_scenario, run_dry


def test_drop_and_bad_reading_rates_match_the_scenario_over_many_draws():
    noise, rng, truth = Noise(0.05, 0.10, (20.0, 80.0)), random.Random(1), (13.05, 80.25)
    readings = [read_gps(rng, noise, truth) for _ in range(40_000)]
    delivered = [r for r in readings if r is not None]
    bad = [r for r in delivered if r.accuracy_m >= 30]
    assert abs(1 - len(delivered) / len(readings) - 0.05) < 0.01
    assert abs(len(bad) / len(delivered) - 0.10) < 0.01


def test_good_and_bad_readings_have_the_promised_accuracy_and_offset():
    noise, rng, truth = Noise(0.0, 0.5, (20.0, 80.0)), random.Random(2), (13.05, 80.25)
    for _ in range(2_000):
        r = read_gps(rng, noise, truth)
        off = haversine_m(truth, r.point)
        if r.accuracy_m >= 30:
            assert 30 <= r.accuracy_m <= 100 and 19 <= off <= 81
        else:
            assert 3 <= r.accuracy_m <= 10 and off == 0


def test_dry_run_point_counts_follow_the_drop_rate(net):
    scenario = make_scenario(drivers={"count": 50, "start": "random_on_graph"}, duration_min=20,
                             noise={"drop_rate": 0.10, "bad_reading_rate": 0.0})
    batches = gps_batches(run_dry(net, scenario))
    expected = 50 * 120  # 20 min at 10x = 120 ticks
    sent = sum(len(b["points"]) for b in batches)
    assert abs(sent / expected - 0.90) < 0.02


def test_sim_ts_moves_forward_by_speed_each_tick(net):
    for speed in (1, 10, 60):
        batches = gps_batches(run_dry(net, make_scenario(speed=speed, duration_min=10, noise={})))
        times = [datetime.fromisoformat(b["sim_ts"]) for b in batches]
        assert len(times) >= 2
        assert {(b - a).total_seconds() for a, b in zip(times, times[1:])} == {speed}


def test_one_batch_per_tick_and_clock_before_it(net):
    lines = run_dry(net, make_scenario(duration_min=1, noise={}))
    ws = [t for m in lines if m["channel"] == "ws" and (t := m["msg"]["type"]) != "route"]
    assert ws[:2] == ["clock", "gps_batch"]
    assert ws.count("gps_batch") == ws.count("clock") == 6


def test_points_follow_the_contract_shape(net):
    point = gps_batches(run_dry(net, make_scenario(duration_min=1)))[0]["points"][0]
    assert set(point) == {"driver_id", "lat", "lng", "accuracy_m", "speed_mps", "heading"}


def test_wandering_drivers_announce_routes_as_lng_lat(net):
    lines = run_dry(net, make_scenario(duration_min=1, noise={}))
    routes = [m["msg"] for m in lines if m["channel"] == "ws" and m["msg"]["type"] == "route"]
    assert routes and all(r["purpose"] == "wander" for r in routes)
    lng, lat = routes[0]["line"]["coordinates"][0]
    assert 80 < lng < 81 and 12 < lat < 14  # [lng, lat] order
