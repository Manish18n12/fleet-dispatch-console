"""The backend's road graph: names, nearest road and driving time."""

import pytest

from app.services.roads import NoRoadNear, Roads


def test_a_known_place_gets_its_road_name(roads: Roads) -> None:
    assert roads.name_near((13.0604, 80.2496)) in {e.name for e in roads._edges}
    assert "Anna Salai" in (roads.name_near((13.0640, 80.2660)) or "")


def test_no_name_when_the_nearest_named_road_is_far(roads: Roads) -> None:
    assert roads.name_near((13.05, 80.31)) is None  # in the sea


def test_a_point_on_another_continent_is_an_error_not_an_endless_search(roads: Roads) -> None:
    with pytest.raises(NoRoadNear):
        roads.nearest((0.0, 0.0))


def test_half_way_along_a_road_costs_half_its_time(roads: Roads) -> None:
    edge = next(e for e in roads._edges if len(e.points) == 2 and e.seconds > 40 and not roads._graph.has_edge(e.end, e.start))
    (lat_a, lng_a), (lat_b, lng_b) = edge.points
    middle = ((lat_a + lat_b) / 2, (lng_a + lng_b) / 2)
    assert roads.seconds_from(middle, edge.end) == pytest.approx(edge.seconds / 2, rel=0.02)


def test_standing_at_a_junction_any_road_can_be_taken(roads: Roads) -> None:
    a, b = list(roads._coords)[100], list(roads._coords)[1500]
    assert roads.seconds_from(roads._coords[a], b) == roads.seconds_between(a, b) > 0
