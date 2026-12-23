"""GET /api/drivers…, /api/route and /api/zones/summary."""

import pytest
from fastapi.testclient import TestClient

from tests.live_helpers import assign, clock, gps, new_order, run_sql

ROAD = "?from=13.0604,80.2496&to=13.0418,80.2341"


def send(client: TestClient, *messages: dict) -> None:
    with client.websocket_connect("/ws/ingest") as sim:
        for message in messages:
            sim.send_json(message)
        sim.send_text("done?")
        sim.receive_json()


def test_one_driver_with_the_current_order(fleet: TestClient) -> None:
    send(fleet, gps())
    assert fleet.get("/api/drivers/D0001").json()["current_order"] is None
    order_id = new_order(fleet)
    assert assign(fleet, order_id) == 200
    driver = fleet.get("/api/drivers/D0001").json()
    assert (driver["status"], driver["online"], driver["zone_id"]) == ("offered", True, "Z-NORTH")
    assert driver["current_order_id"] == driver["current_order"]["id"] == order_id
    assert [d["id"] for d in fleet.get("/api/drivers").json()] == ["D0001", "D0002"]


@pytest.mark.parametrize("path", ["", "/trail", "/route"])
def test_an_unknown_driver_is_404(fleet: TestClient, path: str) -> None:
    response = fleet.get(f"/api/drivers/D0099{path}")
    assert (response.status_code, response.json()["error"]["code"]) == (404, "driver_not_found")


def test_the_trail_holds_only_good_points_of_the_last_minutes(fleet: TestClient) -> None:
    assert fleet.get("/api/drivers/D0001/trail").json()["line"] is None
    bad = gps(13.1004, "2026-12-23T09:20:20+05:30")
    bad["points"][0]["accuracy_m"] = 80
    send(
        fleet, gps(13.1001, "2026-12-23T09:00:10+05:30"), clock("2026-12-23T09:20:00+05:30"),
        gps(13.1002, "2026-12-23T09:20:00+05:30"), bad, gps(13.1003, "2026-12-23T09:20:30+05:30"),
        clock("2026-12-23T09:35:00+05:30"),
    )
    trail = fleet.get("/api/drivers/D0001/trail").json()
    assert (trail["from_sim"], trail["to_sim"]) == ("2026-12-23T09:05:00+05:30", "2026-12-23T09:35:00+05:30")
    assert trail["line"] == {"type": "LineString", "coordinates": [[80.25, 13.1002], [80.25, 13.1003]]}
    assert len(fleet.get("/api/drivers/D0001/trail?minutes=40").json()["line"]["coordinates"]) == 3
    assert fleet.get("/api/drivers/D0001/trail?minutes=5").json()["line"] is None


@pytest.mark.parametrize("minutes", ["0", "121", "x"])
def test_a_trail_of_a_strange_length_is_refused(fleet: TestClient, minutes: str) -> None:
    assert fleet.get(f"/api/drivers/D0001/trail?minutes={minutes}").status_code == 422


def test_the_route_shows_only_what_is_still_ahead(fleet: TestClient) -> None:
    assert fleet.get("/api/drivers/D0001/route").json() == {"driver_id": "D0001", "line": None}
    line = {"type": "LineString", "coordinates": [[80.25, 13.1], [80.25, 13.101], [80.25, 13.102]]}
    send(fleet, {"type": "route", "driver_id": "D0001", "line": line, "purpose": "wander"}, gps(13.1005))
    ahead = fleet.get("/api/drivers/D0001/route").json()["line"]["coordinates"]
    assert ahead[0] == pytest.approx([80.25, 13.1005]) and ahead[1:] == line["coordinates"][1:]
    send(fleet, gps(13.102, "2026-12-23T09:00:20+05:30"))
    assert fleet.get("/api/drivers/D0001/route").json()["line"] is None  # arrived


def test_a_road_route_joins_both_places(client: TestClient) -> None:
    route = client.get(f"/api/route{ROAD}").json()
    points = route["line"]["coordinates"]
    assert points[0] == [80.2496, 13.0604] and points[-1] == [80.2341, 13.0418] and len(points) > 5
    assert 2_600 < route["distance_m"] < 8_000  # 2.67 km in a straight line
    assert 20 < route["distance_m"] / route["duration_s"] * 3.6 < 40  # the speeds of road_speeds.json
    here = client.get("/api/route?from=13.0604,80.2496&to=13.0604,80.2496").json()
    assert len(here["line"]["coordinates"]) >= 2


@pytest.mark.parametrize(("query", "code"), [
    ("?from=13.06&to=13,80", "invalid_request"), ("?from=95,80&to=13,80", "invalid_request"),
    ("?from=a,b&to=13,80", "invalid_request"), ("?to=13,80", "invalid_request"), ("?from=0,0&to=13.05,80.25", "not_near_a_road"),
])
def test_a_route_from_nowhere_is_refused(client: TestClient, query: str, code: str) -> None:
    response = client.get(f"/api/route{query}")
    assert (response.status_code, response.json()["error"]["code"]) == (422, code)


def test_the_zone_summary_counts_drivers_and_orders(fleet: TestClient, test_db_url: str) -> None:
    send(fleet, gps())
    assign(fleet, new_order(fleet))
    new_order(fleet)
    run_sql(test_db_url, "UPDATE sim_clock SET sim_now = '2026-12-23T11:00:00+05:30'")
    zones = {z["zone_id"]: z for z in fleet.get("/api/zones/summary").json()}
    assert zones["Z-NORTH"]["drivers"] == {"free": 0, "offered": 1, "busy": 0, "offline": 0}
    assert zones["Z-CENTRAL"]["drivers"]["offline"] == 1  # D0002 never sent GPS
    assert zones["Z-CENTRAL"]["orders"] == {"created": 1, "assigned": 1, "picked_up": 0, "delivered": 0, "at_risk": 2}
