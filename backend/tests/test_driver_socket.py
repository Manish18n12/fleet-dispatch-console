"""/ws/driver: a person in a browser tab drives, with the real app and database."""

import asyncio
import time
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.services import device
from tests.live_helpers import RESET, assign, clock, gps, new_order, read_until, run_sql, simulator

URL = "/ws/driver/D0001"


def at(second: int) -> str:
    return f"2026-12-23T09:{second // 60:02d}:{second % 60:02d}+05:30"


class Tab:
    """What the driver page does, without the page."""

    def __init__(self, ws: WebSocketTestSession, tab_id: str = "tab-1") -> None:
        self.ws, self.tab_id = ws, tab_id
        self.hello = read_until(ws, "hello")
        self.seq = self.hello["last_seq"]

    def take_over(self) -> "Tab":
        self.ws.send_json({"type": "takeover", "tab_id": self.tab_id})
        assert read_until(self.ws, "control")["controller"] == "human"
        return self

    def queue(self, item: dict[str, Any], second: int = 10, seq: int | None = None, backlog: bool = False) -> dict[str, Any]:
        """Send one item and return its ack."""
        self.seq = self.seq + 1 if seq is None else seq
        self.ws.send_json({"type": "queued", "seq": self.seq, "sent_at": int(time.time() * 1000), "sim_ts": at(second),
                           "backlog": backlog, "item": item})
        ack = read_until(self.ws, "ack")
        assert ack["seq"] == self.seq
        return ack

    def step(self, kind: str, order_id: str, second: int = 10, **extra: Any) -> str:
        return result(self.queue({"kind": kind, "order_id": order_id, **extra}, second))


def result(ack: dict[str, Any]) -> str:
    return ack["error"]["code"] if ack["error"] else ack["result"]


def point(lat: float = 13.1001, lng: float = 80.25, accuracy_m: float = 5) -> dict[str, Any]:
    return {"kind": "gps", "lat": lat, "lng": lng, "accuracy_m": accuracy_m}


def next_control(sim: WebSocketTestSession) -> dict[str, Any]:
    message = sim.receive_json()
    assert (message["type"], message["driver_id"]) == ("control", "D0001")
    return message


def driver(client: TestClient) -> dict[str, Any]:
    return client.get("/api/drivers/D0001").json()


def test_hello_says_everything_the_page_needs(fleet: TestClient) -> None:
    run_id = fleet.post("/api/admin/reset", json=RESET).json()["run_id"]
    with fleet.websocket_connect(URL) as ws:
        hello = read_until(ws, "hello")
    assert hello["driver"]["id"] == "D0001" and hello["driver"]["controller"] == "sim"
    assert (hello["current_order"], hello["pending_offer"], hello["active_tab"]) == (None, None, None)
    assert (hello["last_seq"], hello["run_id"], hello["speed"], hello["paused"]) == (0, run_id, 10, False)


def test_an_unknown_driver_is_closed_with_4404(fleet: TestClient) -> None:
    with fleet.websocket_connect("/ws/driver/D9999") as ws, pytest.raises(WebSocketDisconnect) as closed:
        ws.receive_json()
    assert closed.value.code == 4404


def test_the_whole_job_from_offer_to_release(fleet: TestClient, test_db_url: str) -> None:
    with fleet.websocket_connect(URL) as ws, simulator(fleet) as sim:
        tab = Tab(ws).take_over()
        assert next_control(sim)["controller"] == "human"
        assert result(tab.queue(point())) == "applied"

        order_id = new_order(fleet)
        assert assign(fleet, order_id) == 200
        offer = read_until(ws, "offer")
        assert (offer["order_id"], offer["pickup"]) == (order_id, {"lat": 13.0604, "lng": 80.2496})
        assert offer["deadline"] and offer["expires_at"]

        assert tab.step("accept", order_id) == "applied"
        to_pickup = fleet.get("/api/drivers/D0001/route").json()["line"]["coordinates"]
        assert to_pickup[0] == [80.25, 13.1001] and to_pickup[-1] == [80.2496, 13.0604]
        assert tab.step("picked_up", order_id, 20) == "applied"
        assert fleet.get("/api/drivers/D0001/route").json()["line"]["coordinates"][-1] == [80.2341, 13.0418]

        ws.send_json({"type": "release"})
        assert read_until(ws, "error")["code"] == "order_active"  # nobody could finish the order

        assert tab.step("delivered", order_id, 30, distance_m=4200) == "applied"
        order = fleet.get("/api/orders").json()[0]
        assert (order["status"], order["driver_id"], order["distance_m"]) == ("delivered", "D0001", 4200)
        assert (driver(fleet)["status"], fleet.get("/api/drivers/D0001/route").json()["line"]) == ("free", None)

        ws.send_json({"type": "release"})
        assert read_until(ws, "control")["controller"] == "sim"
        control = next_control(sim)  # and the offer went only to the tab, not to the simulator
        assert (control["controller"], control["loc"]) == ("sim", {"lat": 13.1001, "lng": 80.25})
    types = [r["type"] for r in run_sql(test_db_url, "SELECT type FROM events ORDER BY event_id")]
    assert types == ["driver.control", "order.created", "order.assigned", "order.accepted", "order.picked_up",
                     "order.delivered", "driver.control"]


def test_each_step_sends_the_new_order_before_the_ack(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        tab.queue(point())
        order_id = new_order(fleet)
        assign(fleet, order_id)
        read_until(ws, "offer")
        ws.send_json({"type": "queued", "seq": tab.seq + 1, "sent_at": 1, "sim_ts": at(10), "backlog": False,
                      "item": {"kind": "accept", "order_id": order_id}})
        order = ws.receive_json()
        assert (order["type"], order["order"]["offer"]) == ("order", None) and order["order"]["eta"]
        assert ws.receive_json()["type"] == "ack"


def test_reject_and_an_offer_nobody_answers(fleet: TestClient, test_db_url: str) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        tab.queue(point())
        order_id = new_order(fleet)
        assert assign(fleet, order_id) == 200
        assert tab.step("reject", order_id) == "applied"
        assert driver(fleet)["status"] == "free"

        assert assign(fleet, order_id) == 200
        run_sql(test_db_url, "UPDATE assignments SET expires_at = now() WHERE result = 'pending'")
        assert read_until(ws, "offer_closed") == {"type": "offer_closed", "order_id": order_id, "result": "expired"}
        assert tab.step("accept", order_id) == "offer_expired"
        assert fleet.get("/api/orders").json()[0]["status"] == "created"


def test_a_repeated_number_changes_nothing(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        assert result(tab.queue(point(13.1001))) == "applied"
        assert result(tab.queue(point(13.1009), 11, seq=tab.seq)) == "duplicate"
        assert driver(fleet)["loc"]["lat"] == 13.1001
        assert result(tab.queue({"kind": "accept", "order_id": "O00001"})) == "order_not_found"
        assert result(tab.queue(point(13.1009), 11, seq=tab.seq)) == "duplicate"  # a refused item uses its number too
    with fleet.websocket_connect(URL) as ws:
        assert read_until(ws, "hello")["last_seq"] == tab.seq


def test_only_the_tab_in_charge_is_heard_and_the_simulator_is_not(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as first_ws, simulator(fleet) as sim:
        first = Tab(first_ws, "first")
        assert result(first.queue(point())) == "not_taken_over"  # nobody has taken over yet
        first.seq -= 1
        first.take_over()
        assert result(first.queue(point())) == "applied"
        with fleet.websocket_connect(URL) as second_ws:
            second = Tab(second_ws, "second")
            assert second.hello["active_tab"] == "first"
            assert result(second.queue(point(13.1005), seq=2)) == "not_taken_over"
            second.take_over()
            assert result(second.queue(point(13.1002), 11, seq=2)) == "applied"  # its number was not used up
            assert read_until(first_ws, "replaced")["message"]
            with pytest.raises(WebSocketDisconnect) as closed:
                first_ws.receive_json()
            assert closed.value.code == 4001
            sim.send_json(gps(13.1100, at(12)))
            sim.send_text("done?")
            while sim.receive_json()["type"] != "error":
                pass
            assert driver(fleet)["loc"]["lat"] == 13.1002


def test_the_same_page_on_a_new_connection_is_not_told_that_it_was_replaced(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as old_ws:
        Tab(old_ws).take_over()
        with fleet.websocket_connect(URL) as new_ws:
            new = Tab(new_ws)
            assert new.hello["active_tab"] == "tab-1" and new.hello["driver"]["controller"] == "human"
            new.take_over()
            with pytest.raises(WebSocketDisconnect):
                while old_ws.receive_json()["type"] != "replaced":
                    pass
            assert result(new.queue(point())) == "applied"


def test_a_lost_connection_keeps_the_driver_and_a_new_page_sees_the_open_offer(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws:
        Tab(ws).take_over().queue(point())
    order_id = new_order(fleet)
    assert driver(fleet)["controller"] == "human" and assign(fleet, order_id) == 200
    with fleet.websocket_connect(URL) as ws, fleet.websocket_connect("/ws/ingest") as sim:
        tab = Tab(ws)
        assert tab.hello["pending_offer"]["order_id"] == tab.hello["current_order"]["id"] == order_id
        # A simulator that connects late hears who drives whom, and gets the open offer after a release.
        assert [sim.receive_json()["controller"] for _ in range(2)] == ["human", "sim"]
        tab.take_over()
        assert next_control(sim)["controller"] == "human"
        ws.send_json({"type": "release"})
        assert next_control(sim) == {"type": "control", "driver_id": "D0001", "controller": "sim",
                                     "loc": {"lat": 13.1001, "lng": 80.25}}
        assert (sim.receive_json()["type"], order_id) == ("offer", order_id)


def test_a_reset_gives_every_open_page_a_new_hello_and_control_back_to_the_simulator(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        tab.queue(point())
        run_id = fleet.post("/api/admin/reset", json=RESET).json()["run_id"]
        hello = read_until(ws, "hello")
        assert (hello["run_id"], hello["active_tab"], hello["last_seq"]) == (run_id, None, 0)
        assert hello["driver"]["controller"] == "sim"
        assert result(tab.queue(point())) == "not_taken_over"
        other = [{**RESET["drivers"][1]}]
        fleet.post("/api/admin/reset", json={**RESET, "drivers": other})
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 4404


def test_points_of_the_tab_get_the_same_checks_and_reach_the_map(fleet: TestClient, test_db_url: str) -> None:
    with fleet.websocket_connect(URL) as ws, fleet.websocket_connect("/ws/dispatch") as page:
        tab = Tab(ws).take_over()
        tab.queue(point(13.1001), backlog=True)
        shown = read_until(page, "locations")["drivers"][0]
        assert (shown["lat"], shown["backlog"]) == (13.1001, True) and shown["sent_at"] > 1_700_000_000_000
        assert result(tab.queue(point(13.9), 11)) == "applied"  # an impossible jump: dropped, but the tab may forget it
        assert result(tab.queue(point(13.1001), 3000)) == "applied"  # 50 minutes in the future
        assert result(tab.queue(point(13.1003, accuracy_m=80), 12)) == "applied"
        assert driver(fleet)["loc"]["lat"] == 13.1001
    rows = run_sql(test_db_url, "SELECT source, seq, low_accuracy FROM location_history ORDER BY seq")
    assert [tuple(r) for r in rows] == [("device", 1, False), ("device", 4, True)]


@pytest.mark.parametrize("item", [
    {"kind": "gps", "lat": 95, "lng": 80, "accuracy_m": 5}, {"kind": "dance"}, "text", None,
    {"kind": "accept", "order_id": "O1'; DROP TABLE orders; --"}, {"kind": "voice_note", "text": "x" * 1001},
])
def test_an_item_nobody_can_read_is_refused_with_its_number(fleet: TestClient, item: Any) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        assert result(tab.queue(item)) == "bad_item"
        assert result(tab.queue(point())) == "applied"


@pytest.mark.parametrize(("text", "code"), [
    ("not json", "bad_message"), ("[1]", "unknown_type"), ('{"type": "fly"}', "unknown_type"),
    ('{"type": "takeover"}', "bad_message"), ('{"type": "queued", "seq": 0}', "bad_message"),
    ('{"type": "release"}', "not_taken_over"),
])
def test_a_bad_message_gets_an_error_and_the_page_stays_connected(fleet: TestClient, text: str, code: str) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws)
        ws.send_text(text)
        assert read_until(ws, "error")["code"] == code
        tab.take_over()


def test_the_page_hears_the_clock(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws, simulator(fleet) as sim:
        Tab(ws)
        sim.send_json(clock(at(5), paused=True))
        assert read_until(ws, "clock") == {"type": "clock", "sim_now": at(5), "speed": 10, "paused": True}


def test_a_problem_note_is_saved_once_where_the_driver_is(fleet: TestClient, test_db_url: str) -> None:
    note = {"kind": "voice_note", "text": "Flat tyre'); DROP TABLE orders; --"}
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        assert result(tab.queue(point())) == "applied"
        assert result(tab.queue(note)) == "applied"
        assert result(tab.queue(note, seq=2)) == "duplicate"
    rows = run_sql(
        test_db_url,
        "SELECT v.text, ST_Distance(v.loc, d.last_loc) AS metres FROM voice_notes v JOIN drivers d ON d.id = v.driver_id",
    )
    assert [(row["text"], row["metres"]) for row in rows] == [(note["text"], 0)]


def test_a_note_from_the_page_gives_the_order_and_the_page_a_later_eta(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as ws:
        tab = Tab(ws).take_over()
        assert result(tab.queue(point())) == "applied"
        order_id = new_order(fleet)
        assert assign(fleet, order_id) == 200
        assert tab.step("accept", order_id) == "applied"
        before = fleet.get("/api/orders").json()[0]
        assert result(tab.queue({"kind": "voice_note", "text": "Puncture, 25 minutes delay"})) == "applied"
        while (told := read_until(ws, "order")["order"])["delay_min"] == 0:
            pass
    incident = fleet.get("/api/incidents").json()[0]
    assert (incident["type"], incident["source"], incident["affected_order_ids"]) == ("vehicle_issue", "rule", [order_id])
    assert told["delay_min"] == 25
    assert datetime.fromisoformat(told["eta"]) - datetime.fromisoformat(before["eta"]) == timedelta(minutes=25)


def test_a_release_during_a_takeover_does_not_take_the_driver_away_again(
    fleet: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    really_take_over = device.take_over

    async def slow_take_over(*args: Any) -> device.Handover:
        done = await really_take_over(*args)
        await asyncio.sleep(0.5)  # the first tab releases in this gap
        return done

    with fleet.websocket_connect(URL) as first_ws, fleet.websocket_connect(URL) as second_ws:
        Tab(first_ws, "first").take_over()
        second = Tab(second_ws, "second")
        monkeypatch.setattr(device, "take_over", slow_take_over)
        second_ws.send_json({"type": "takeover", "tab_id": "second"})
        time.sleep(0.2)
        first_ws.send_json({"type": "release"})
        assert read_until(second_ws, "control")["controller"] == "human"
        assert result(second.queue(point())) == "applied" and driver(fleet)["controller"] == "human"


def test_the_answer_to_a_takeover_counts_what_the_old_tab_sent_last(fleet: TestClient) -> None:
    with fleet.websocket_connect(URL) as first_ws, fleet.websocket_connect(URL) as second_ws:
        first = Tab(first_ws, "first").take_over()
        assert read_until(second_ws, "hello")["last_seq"] == 0
        first.queue(point())
        second_ws.send_json({"type": "takeover", "tab_id": "second"})
        assert read_until(second_ws, "control")["last_seq"] == 1
