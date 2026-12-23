import pytest

from sim.motion import Cursor, Route, Segment
from sim.roadgraph import graph_path
from sim.scenario import ZONES, ScenarioError, load, parse

from conftest import scenario_dict


def straight(length_m: float, speed: float, end: str = "n") -> Segment:
    return Segment(((13.0, 80.0), (13.0, 80.0 + length_m / 108_000)), length_m, speed, end)


def test_cursor_moves_at_the_segment_speed_and_finishes():
    cur = Cursor(Route((straight(100, 10),)))
    cur.advance(5)
    assert cur.offset_m == pytest.approx(50) and not cur.finished
    cur.advance(10)
    assert cur.finished and cur.position()[0] == straight(100, 10).pts[-1]


def test_cursor_carries_leftover_time_into_the_next_segment():
    cur = Cursor(Route((straight(100, 10), straight(100, 5))))
    cur.advance(12)  # 10 s on the first, 2 s at 5 m/s on the second
    assert cur.index == 1 and cur.offset_m == pytest.approx(10)


def test_remaining_route_starts_at_the_current_point():
    cur = Cursor(Route((straight(100, 10), straight(100, 10))))
    cur.advance(4)
    rest = cur.remaining()
    assert rest.length_m == pytest.approx(160)
    assert rest.segments[0].pts[0] == pytest.approx(cur.position()[0])


def test_route_length_is_the_sum_of_graph_edge_lengths(net):
    a, b = net.node_ids[10], net.node_ids[2000]
    route = net.route(a, b)
    assert route.length_m == pytest.approx(sum(s.length_m for s in route.segments)) and route.length_m > 0
    assert route.segments[-1].end_node == b


def test_graph_file_is_small_enough_to_commit_and_covers_every_zone(net):
    assert graph_path().stat().st_size < 25_000_000
    for zone_id, box in ZONES.items():
        assert net.nodes_in(box), f"no graph nodes in {zone_id}"


def test_scenario_files_in_the_repo_load():
    for name, drivers in (("normal_shift", 50), ("compare_40_orders", 10), ("scale_test", 50)):
        sc = load(graph_path().parents[1] / "scenarios" / f"{name}.json")
        assert sc.driver_count == drivers and sc.seed == 42


def test_compare_scenario_matches_the_contract():
    sc = load(graph_path().parents[1] / "scenarios" / "compare_40_orders.json")
    assert (len(sc.orders), sc.idle, sc.lockstep) == (40, "park", True)
    assert all(o.deadline_min > o.at_min for o in sc.orders)


@pytest.mark.parametrize("change", [{"start": "2026-12-23T09:00:00"}, {"dispatch": "magic"}, {"idle": "dance"},
                                    {"speed": 0}, {"noise": {"drop_rate": 2}}])
def test_bad_scenarios_get_a_clear_error(change):
    with pytest.raises(ScenarioError):
        parse(scenario_dict(**change))


def test_drivers_flag_overrides_the_file_and_a_listed_driver_set_is_cut_down():
    sc = parse(scenario_dict(drivers=[{"id": "D0001", "lat": 13.0, "lng": 80.2}, {"id": "D0002", "lat": 13.1, "lng": 80.2}]))
    assert sc.with_overrides(drivers=1).driver_count == 1
    with pytest.raises(ScenarioError):
        sc.with_overrides(drivers=3)
    assert parse(scenario_dict()).with_overrides(drivers=80, speed=60).driver_count == 80


def test_grid_nearest_node_matches_a_full_scan(net):
    import random

    from sim.geo import haversine_m
    rng = random.Random(3)
    for _ in range(300):
        p = (rng.uniform(12.85, 13.2), rng.uniform(80.15, 80.35))  # includes points outside the graph box
        slow = min(net.node_ids, key=lambda n: (haversine_m(p, net.coords[n]), int(n)))
        assert net.nearest_node(p) == slow
