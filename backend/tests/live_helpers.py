"""Set-up shared by the tests that talk to the app over WebSockets."""

import asyncio
import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import asyncpg
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession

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


def new_order(client: TestClient) -> str:
    body = {"pickup": {"lat": 13.0604, "lng": 80.2496}, "dropoff": {"lat": 13.0418, "lng": 80.2341},
            "deadline": "2026-12-23T10:00:00+05:30"}
    return client.post("/api/orders", json=body).json()["id"]


def assign(client: TestClient, order_id: str) -> int:
    return client.post(f"/api/orders/{order_id}/assign", json={"driver_id": "D0001", "source": "manual"}).status_code


@contextmanager
def simulator(client: TestClient) -> Iterator[WebSocketTestSession]:
    """A connected simulator that has already heard who drives whom."""
    drivers = client.get("/api/drivers").json()
    with client.websocket_connect("/ws/ingest") as sim:
        for _ in drivers:
            assert sim.receive_json()["type"] == "control"
        yield sim
