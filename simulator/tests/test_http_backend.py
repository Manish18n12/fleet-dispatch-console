"""HttpBackend against stand-ins: httpx's mock transport for REST, a tiny local websocket server for /ws/ingest.

This proves our side of the wire format only. It is not the real backend.
"""
import asyncio
import json

import httpx
import pytest
from websockets.asyncio.server import serve

from sim import backend as backend_module
from sim.backend import BackendError, HttpBackend, RunReplaced
from sim.engine import Simulation

from conftest import make_scenario


def rest_handler(calls: list, *, fail_pickup: bool = False):
    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, request.url.path, body))
        path = request.url.path
        if path == "/health":
            return httpx.Response(200, json={"ok": True, "sim_now": "2100-01-01T00:00:00+05:30"})
        if path.endswith("/suggestions"):
            return httpx.Response(200, json={"suggestions": [{"rank": 1, "driver_id": "D0001"}]})
        if path.endswith("/pickup") and fail_pickup:
            return httpx.Response(409, json={"error": {"code": "bad_status", "message": "nope"}})
        if path == "/api/drivers/D0001":
            order = {"id": "O00001", "status": "assigned"}
            return httpx.Response(200, json={"id": "D0001", "status": "busy", "current_order": order})
        if path == "/api/orders":
            return httpx.Response(201, json={"id": "O00001", "status": "created"})
        return httpx.Response(200, json={"ok": True, "run_id": "run-1"})
    return handle


async def with_ws_server(run):
    received: list[dict] = []

    async def handler(ws):
        async for raw in ws:
            received.append(json.loads(raw))

    async with serve(handler, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        await run(f"http://127.0.0.1:{port}", received)
    return received


def order_scenario(net):
    a, b = net.node_ids[100], net.node_ids[1500]
    pt = lambda n: {"lat": net.coords[n][0], "lng": net.coords[n][1]}  # noqa: E731
    return make_scenario(drivers=[{"id": "D0001", **pt(a)}], idle="park", lockstep=True, dispatch="rule", noise={},
                         duration_min=5, orders=[{"ref": "h-1", "at_min": 0.2, "pickup": pt(b), "dropoff": pt(a), "deadline_min": 100}])


def test_full_run_over_http_and_ws_sends_reset_first_then_clock_and_stamped_gps(net):
    calls: list = []

    async def run(base_url, _received):
        sim = Simulation(order_scenario(net), net, HttpBackend(base_url, httpx.MockTransport(rest_handler(calls))), pace=False)
        await sim.run()

    received = asyncio.run(with_ws_server(run))
    assert calls[0][1] == "/api/admin/reset" and calls[0][2]["drivers"][0]["id"] == "D0001"
    assert received[0]["type"] == "clock" and received[0]["paused"] is True  # lockstep: paused first
    batch = next(m for m in received if m["type"] == "gps_batch")
    assert isinstance(batch["sent_at"], int) and batch["sent_at"] > 1_700_000_000_000
    assert any(path == "/api/orders" for _, path, _ in calls)
    assert any(path.endswith("/assign") and body == {"driver_id": "D0001", "source": "rule"} for _, path, body in calls)


def test_a_409_from_the_backend_is_logged_and_the_run_keeps_going(net, capsys):
    calls: list = []
    a, b = net.node_ids[100], net.node_ids[101]
    pt = lambda n: {"lat": net.coords[n][0], "lng": net.coords[n][1]}  # noqa: E731
    scenario = make_scenario(drivers=[{"id": "D0001", **pt(a)}], idle="park", lockstep=True, dispatch="rule", noise={},
                             duration_min=20, orders=[{"ref": "h-1", "at_min": 0.2, "pickup": pt(b), "dropoff": pt(a), "deadline_min": 100}])

    async def run(base_url, _received):
        sim = Simulation(scenario, net, HttpBackend(base_url, httpx.MockTransport(rest_handler(calls, fail_pickup=True))), pace=False)
        summary = await sim.run()
        assert summary["orders_delivered"] == 0

    asyncio.run(with_ws_server(run))
    assert "409 bad_status" in capsys.readouterr().err


def test_error_body_is_parsed_into_code_and_status():
    async def go():
        backend = HttpBackend("http://x", httpx.MockTransport(
            lambda r: httpx.Response(409, json={"error": {"code": "driver_not_free", "message": "Driver D0007 is not free."}})))
        with pytest.raises(BackendError) as info:
            await backend.assign("O00001", "D0007", "rule")
        assert (info.value.status, info.value.code) == (409, "driver_not_free")
    asyncio.run(go())


def test_unreachable_backend_prints_a_clear_message_and_keeps_retrying(monkeypatch, capsys):
    monkeypatch.setattr(backend_module, "RETRY_S", 0.05)

    async def go():
        def refuse(request):
            raise httpx.ConnectError("connection refused")
        backend = HttpBackend("http://localhost:8000", httpx.MockTransport(refuse))
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(backend.start({"drivers": []}), 0.5)
    asyncio.run(go())
    err = capsys.readouterr().err
    assert err.count("not reachable") >= 2 and "Retrying" in err


def test_an_older_run_stops_when_the_server_says_a_newer_one_started(net):
    paths: list[str] = []

    async def handler(ws):
        paths.append(ws.request.path)
        await ws.recv()
        await ws.close(code=4002)

    async def run():
        async with serve(handler, "127.0.0.1", 0) as server:
            url = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            sim = Simulation(make_scenario(duration_min=60), net, HttpBackend(url, httpx.MockTransport(rest_handler([]))), pace=True)
            await asyncio.wait_for(sim.run(), 15)

    with pytest.raises(RunReplaced):
        asyncio.run(run())
    assert paths == ["/ws/ingest?run_id=run-1"]  # it did not connect again


def test_waiting_for_the_clock_asks_until_the_backend_has_saved_it():
    saved = iter([None, "2026-12-23T09:00:00+05:30", "2026-12-23T03:30:10+00:00"])  # the last one is 09:00:10 in Chennai

    async def go():
        backend = HttpBackend("http://x", httpx.MockTransport(lambda r: httpx.Response(200, json={"sim_now": next(saved)})))
        await backend.wait_for_clock("2026-12-23T09:00:10+05:30")
    asyncio.run(go())
    assert next(saved, "all three were asked for") == "all three were asked for"
