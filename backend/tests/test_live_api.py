"""REST and WebSockets together: reset, zones, ingest and the dispatcher feed, on the test database."""

import asyncio
import json
import time
from datetime import datetime
from collections.abc import Callable, Iterator
from typing import Any

import asyncpg
import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.ws import hub as hub_module
from app.ws.hub import DispatchHub

START = "2026-12-23T09:00:00+05:30"
DRIVERS = [
    {"id": "D0001", "name": "Arun K", "lat": 13.10, "lng": 80.25},
    {"id": "D0002", "name": "Uma S", "lat": 13.05, "lng": 80.25},
]
RESET = {"scenario": "test", "seed": 7, "start": START, "speed": 10, "drivers": DRIVERS}


def clock(sim_now: str = START, paused: bool = False) -> dict[str, Any]:
    return {"type": "clock", "sim_now": sim_now, "speed": 10, "paused": paused, "scenario": "test", "seed": 7}


def gps(lat: float = 13.1001, sim_ts: str = "2026-12-23T09:00:10+05:30") -> dict[str, Any]:
    point = {"driver_id": "D0001", "lat": lat, "lng": 80.25, "accuracy_m": 5, "speed_mps": 7, "heading": 0}
    return {"type": "gps_batch", "sim_ts": sim_ts, "sent_at": int(time.time() * 1000), "points": [point]}


def read_until(ws: WebSocketTestSession, wanted: str) -> dict[str, Any]:
    """Next message of one type. A ping comes every 5 s, so a missing message fails instead of hanging."""
    for _ in range(12):
        message = ws.receive_json()
        if message["type"] == wanted:
            return message
    raise AssertionError(f"no {wanted} message came")


def run_sql(url: str, sql: str, *args: Any) -> list[asyncpg.Record]:
    async def job() -> list[asyncpg.Record]:
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql, *args)
        finally:
            await conn.close()

    return asyncio.run(job())


def add_event(url: str, order_id: str) -> int:
    sql = "INSERT INTO events (type, payload) VALUES ('order.created', $1) RETURNING event_id"
    return run_sql(url, sql, json.dumps({"id": order_id}))[0]["event_id"]


@pytest.fixture
def fleet(client: TestClient) -> Iterator[TestClient]:
    assert client.post("/api/admin/reset", json=RESET).json()["ok"] is True
    yield client


def test_zones_are_geojson(client: TestClient) -> None:
    body = client.get("/api/zones").json()
    assert body["type"] == "FeatureCollection"
    assert {f["properties"]["id"] for f in body["features"]} == {"Z-NORTH", "Z-CENTRAL", "Z-SOUTH", "Z-OMR"}
    ring = body["features"][0]["geometry"]["coordinates"][0]
    assert ring[0] == ring[-1] and 80 < ring[0][0] < 81  # closed, and longitude comes first


def test_reset_replaces_drivers_clears_the_run_and_restarts_order_numbers(
    fleet: TestClient, test_db_url: str
) -> None:
    new_order = (
        "INSERT INTO orders (pickup, dropoff, created_sim, deadline) VALUES"
        " ('POINT(80.2 13)', 'POINT(80.2 13)', now(), now() + interval '1 hour') RETURNING id"
    )
    assert run_sql(test_db_url, new_order)[0]["id"] == "O00001"
    first_event = add_event(test_db_url, "O00001")
    assert fleet.post("/api/admin/reset", json=RESET).status_code == 200

    assert run_sql(test_db_url, "SELECT count(*) FROM orders")[0][0] == 0
    drivers = run_sql(test_db_url, "SELECT id, status, controller, last_sim_ts, last_seq FROM drivers ORDER BY id")
    assert [tuple(d) for d in drivers] == [(f"D000{n}", "free", "sim", datetime.fromisoformat(START), 0) for n in (1, 2)]
    assert run_sql(test_db_url, new_order)[0]["id"] == "O00001"
    assert add_event(test_db_url, "O00001") > first_event


@pytest.mark.parametrize("change", [
    {"drivers": []}, {"drivers": [DRIVERS[0], DRIVERS[0]]}, {"speed": 0}, {"start": "yesterday"},
    {"drivers": [{**DRIVERS[0], "id": "X1"}]}, {"start": "9999-12-31T23:59:59-05:00"},
])
def test_a_bad_reset_is_refused_and_changes_nothing(client: TestClient, test_db_url: str, change: dict) -> None:
    response = client.post("/api/admin/reset", json={**RESET, **change})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"
    assert run_sql(test_db_url, "SELECT count(*) FROM drivers")[0][0] == 50


def test_gps_reaches_the_dispatcher_with_its_sent_at(fleet: TestClient) -> None:
    with fleet.websocket_connect("/ws/dispatch") as page, fleet.websocket_connect("/ws/ingest") as sim:
        assert read_until(page, "hello")["sim_now"] == START
        assert [d["online"] for d in read_until(page, "snapshot")["drivers"]] == [False, False]
        sim.send_json(clock())
        assert read_until(page, "clock")["speed"] == 10
        message = gps()
        sim.send_json(message)
        [moved] = read_until(page, "locations")["drivers"]  # only the driver that changed
        assert (moved["id"], moved["lat"], moved["sent_at"]) == ("D0001", 13.1001, message["sent_at"])


@pytest.mark.parametrize(("bad", "code"), [
    ("not json", "bad_message"), ("[1, 2]", "bad_message"), ("[" * 100_000, "bad_message"),
    ('{"type": "hack"}', "unknown_type"), ('{"type": ["gps_batch"]}', "unknown_type"),
    (json.dumps({"type": "gps_batch"}), "bad_message"),
    (json.dumps({**gps(), "sim_ts": "0001-01-01T00:00:00+05:30"}), "bad_message"),
    (json.dumps(gps(sim_ts="2027-12-23T09:00:00+05:30")), "sim_ts_in_future"),
    (json.dumps(gps(lat=12.0)), "bad_points"), (json.dumps(gps(lat=float("nan"))), "bad_points"),
    (json.dumps({**clock(), "speed": -1}), "bad_message"),
    (json.dumps({"type": "route", "driver_id": "D0001", "purpose": "wander",
                 "line": {"type": "LineString", "coordinates": [[80.2, 95]]}}), "bad_message"),
])
def test_a_bad_message_gets_an_error_and_the_next_good_one_still_works(
    fleet: TestClient, bad: str, code: str
) -> None:
    with fleet.websocket_connect("/ws/dispatch") as page, fleet.websocket_connect("/ws/ingest") as sim:
        sim.send_json(gps())
        read_until(page, "locations")  # the driver now has a last position, so a jump can be noticed
        sim.send_text(bad)
        assert sim.receive_json()["code"] == code
        sim.send_json(gps(lat=13.1002, sim_ts="2026-12-23T09:00:20+05:30"))
        assert read_until(page, "locations")["drivers"][0]["lat"] == 13.1002


def test_binary_data_is_refused_too(fleet: TestClient) -> None:
    with fleet.websocket_connect("/ws/ingest") as sim:
        sim.send_bytes(b"\x00\xff")
        assert sim.receive_json()["code"] == "bad_message"


def test_route_is_saved(fleet: TestClient, test_db_url: str) -> None:
    line = {"type": "LineString", "coordinates": [[80.25, 13.1], [80.26, 13.11]]}
    with fleet.websocket_connect("/ws/ingest") as sim:
        sim.send_json({"type": "route", "driver_id": "D0001", "line": line, "purpose": "wander"})
        sim.send_text("done?")
        sim.receive_json()  # messages are handled in order, so the route is in by now
    saved = run_sql(test_db_url, "SELECT ST_AsGeoJSON(route) AS line FROM drivers WHERE id = 'D0001'")[0]["line"]
    assert json.loads(saved) == line


def test_reset_sends_open_pages_a_new_snapshot(fleet: TestClient) -> None:
    with fleet.websocket_connect("/ws/dispatch") as page:
        assert len(read_until(page, "snapshot")["drivers"]) == 2
        fleet.post("/api/admin/reset", json={**RESET, "drivers": DRIVERS[:1]})
        assert page.receive_json()["type"] == "hello"
        assert [d["id"] for d in read_until(page, "snapshot")["drivers"]] == ["D0001"]


def test_reconnect_replays_only_missed_events_then_continues_live(fleet: TestClient, test_db_url: str) -> None:
    seen = add_event(test_db_url, "O00001")
    missed = [add_event(test_db_url, f"O0000{n}") for n in (2, 3)]
    with fleet.websocket_connect(f"/ws/dispatch?last_event_id={seen}") as page:
        messages = [page.receive_json() for _ in range(4)]
        assert [m["type"] for m in messages] == ["hello", "event", "event", "snapshot"]
        assert [m["event_id"] for m in messages[1:3]] == missed
        assert messages[3]["last_event_id"] == missed[-1]
        live = add_event(test_db_url, "O00004")
        event = read_until(page, "event")
        assert (event["event_id"], event["payload"]) == (live, {"id": "O00004"})


@pytest.mark.parametrize("bad", ["-1", "abc", str(2**63)])
def test_a_bad_last_event_id_is_refused(fleet: TestClient, bad: str) -> None:
    with pytest.raises(WebSocketDisconnect), fleet.websocket_connect(f"/ws/dispatch?last_event_id={bad}"):
        pass


def test_the_first_point_of_a_run_must_be_near_the_start_position(fleet: TestClient) -> None:
    """Without this, one point in the sea would be believed and every real one after it refused."""
    with fleet.websocket_connect("/ws/ingest") as sim:
        sim.send_json(gps(lat=0))
        assert sim.receive_json()["code"] == "bad_points"


def test_a_new_run_stops_the_older_simulator(client: TestClient, test_db_url: str) -> None:
    old_run = client.post("/api/admin/reset", json=RESET).json()["run_id"]
    with client.websocket_connect(f"/ws/ingest?run_id={old_run}") as old_sim:
        client.post("/api/admin/reset", json=RESET)
        old_sim.send_json(clock(sim_now="2026-12-23T15:00:00+05:30"))
        with pytest.raises(WebSocketDisconnect) as closed:
            old_sim.receive_json()
        assert closed.value.code == 4002
    assert run_sql(test_db_url, "SELECT sim_now FROM sim_clock")[0][0] == datetime.fromisoformat(START)


class FakePage:
    """Stands in for a browser's WebSocket: `sent` is what it got, `stuck` makes it stop reading."""

    def __init__(self, stuck: bool = False) -> None:
        self.sent: list[dict[str, Any]] = []
        self.closed_with: int | None = None
        self.stuck = stuck
        self.leave = asyncio.Event()

    async def send_text(self, text: str) -> None:
        if self.stuck:
            await asyncio.Event().wait()
        self.sent.append(json.loads(text))

    async def receive(self) -> dict[str, str]:
        await self.leave.wait()
        return {"type": "websocket.disconnect"}

    async def close(self, code: int) -> None:
        self.closed_with = code


async def wait_until(done: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not done():
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_an_event_that_commits_while_the_snapshot_is_read_arrives_exactly_once(
    pool: asyncpg.Pool, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, page = DispatchHub(pool), FakePage()
    insert = "INSERT INTO events (type, payload) VALUES ('order.created', '{}') RETURNING event_id"
    committed: list[int] = []
    real_read = hub_module.read_dispatch_state

    async def read_with_events_around_it(*args: Any) -> Any:
        committed.append(await pool.fetchval(insert))  # before the snapshot: the snapshot covers it
        await hub.send_new_events()
        state = await real_read(*args)
        committed.append(await pool.fetchval(insert))  # after it: only the held messages have it
        await hub.send_new_events()
        return state

    monkeypatch.setattr(hub_module, "read_dispatch_state", read_with_events_around_it)
    serving = asyncio.create_task(hub.serve(page, None))
    await wait_until(lambda: len(page.sent) >= 3)
    page.leave.set()
    await serving

    assert [m["type"] for m in page.sent] == ["hello", "snapshot", "event"]
    assert page.sent[1]["last_event_id"] == committed[0]
    assert page.sent[2]["event_id"] == committed[1]


@pytest.mark.asyncio
async def test_a_page_that_stops_reading_is_closed_and_others_go_on(pool: asyncpg.Pool) -> None:
    hub, stuck, good = DispatchHub(pool), FakePage(stuck=True), FakePage()
    serving = [asyncio.create_task(hub.serve(page, None)) for page in (stuck, good)]
    await wait_until(lambda: len(good.sent) == 2)
    for _ in range(hub_module.MAX_UNSENT + 5):
        await hub.send_ping()
        await asyncio.sleep(0.001)
    await wait_until(lambda: stuck.closed_with is not None)
    assert stuck.closed_with == 1013 and good.closed_with is None
    good.leave.set()
    await asyncio.gather(*serving)


@pytest.mark.asyncio
async def test_a_burst_of_events_does_not_close_a_healthy_page(pool: asyncpg.Pool) -> None:
    hub, page = DispatchHub(pool), FakePage()
    serving = asyncio.create_task(hub.serve(page, None))
    await wait_until(lambda: len(page.sent) == 2)
    await pool.execute("INSERT INTO events (type, payload) SELECT 'order.created', '{}' FROM generate_series(1, 400)")
    await hub.send_new_events()
    await wait_until(lambda: len(page.sent) == 402)
    assert page.closed_with is None
    page.leave.set()
    await serving


def new_order(client: TestClient) -> str:
    body = {"pickup": {"lat": 13.0604, "lng": 80.2496}, "dropoff": {"lat": 13.0418, "lng": 80.2341},
            "deadline": "2026-12-23T10:00:00+05:30"}
    return client.post("/api/orders", json=body).json()["id"]


def assign(client: TestClient, order_id: str) -> int:
    return client.post(f"/api/orders/{order_id}/assign", json={"driver_id": "D0001", "source": "manual"}).status_code


def test_the_simulator_hears_about_an_offer_and_its_end(fleet: TestClient, test_db_url: str) -> None:
    with fleet.websocket_connect("/ws/ingest") as sim:
        sim.send_json(gps())
        sim.send_text("done?")
        sim.receive_json()  # the driver is online by now
        order_id = new_order(fleet)
        assert assign(fleet, order_id) == 200
        offer = sim.receive_json()
        assert (offer["type"], offer["order_id"], offer["driver_id"]) == ("offer", order_id, "D0001")
        assert offer["pickup"] == {"lat": 13.0604, "lng": 80.2496} and offer["expires_at"]
        run_sql(test_db_url, "UPDATE assignments SET expires_at = now()")
        closed = sim.receive_json()
        assert closed == {"type": "offer_closed", "order_id": order_id, "driver_id": "D0001", "result": "expired"}


def test_an_old_simulator_gets_no_offers_of_the_new_run(fleet: TestClient) -> None:
    with fleet.websocket_connect("/ws/ingest") as old_sim:
        old_sim.send_text("done?")
        old_sim.receive_json()
        fleet.post("/api/admin/reset", json=RESET)
        with fleet.websocket_connect("/ws/ingest") as sim:
            sim.send_json(gps())
            sim.send_text("done?")
            sim.receive_json()
            assert assign(fleet, new_order(fleet)) == 200
            assert sim.receive_json()["type"] == "offer"
        old_sim.send_json(gps())
        with pytest.raises(WebSocketDisconnect):  # the first thing it hears is that its run is over
            old_sim.receive_json()


def test_order_events_reach_the_page_and_positions_carry_no_status(fleet: TestClient) -> None:
    """A status in `locations` could be older than the event before it and show the driver as free again."""
    with fleet.websocket_connect("/ws/dispatch") as page, fleet.websocket_connect("/ws/ingest") as sim:
        read_until(page, "snapshot")
        sim.send_json(gps())
        assert not {"status", "controller"} & read_until(page, "locations")["drivers"][0].keys()
        order_id = new_order(fleet)
        assert assign(fleet, order_id) == 200
        created, assigned = read_until(page, "event"), read_until(page, "event")
        assert (created["event_type"], assigned["event_type"]) == ("order.created", "order.assigned")
        assert (assigned["payload"]["id"], assigned["payload"]["driver_id"]) == (order_id, "D0001")
