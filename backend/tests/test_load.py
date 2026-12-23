"""The numbers of the scale test come from here."""

import asyncpg
import pytest
from fastapi.testclient import TestClient

from app.services.load import LoadMeter
from app.ws.hub import DispatchHub
from tests.live_helpers import RESET, gps, read_until, simulator


def test_load_counts_points_and_starts_again_with_a_reset(fleet: TestClient) -> None:
    fleet.post("/api/admin/reset", json=RESET)
    with fleet.websocket_connect("/ws/dispatch") as page, simulator(fleet) as sim:
        read_until(page, "snapshot")
        sim.send_json(gps())
        read_until(page, "locations")
        load = fleet.get("/api/admin/load").json()
        assert (load["points_received"], load["points_moved"], load["points_refused"], load["batches"]) == (1, 1, 0, 1)
        assert 0 < load["db_write_ms_p50"] <= load["db_write_ms_p95"]
    fleet.post("/api/admin/reset", json=RESET)
    assert fleet.get("/api/admin/load").json()["points_received"] == 0


@pytest.mark.asyncio
async def test_a_position_replaced_by_a_newer_one_is_counted_and_not_sent(pool: asyncpg.Pool) -> None:
    load = LoadMeter()
    hub, sent = DispatchHub(pool, load), []
    hub.broadcast = sent.extend
    for lat in (13.01, 13.02):
        hub.driver_moved([{"id": "D0001", "lat": lat}, {"id": "D0002", "lat": 13.0}][: 2 if lat == 13.01 else 1])
    await hub.send_locations()
    hub.driver_moved([{"id": "D0001", "lat": 13.03}])
    await hub.send_locations()
    assert [[(d["id"], d["lat"]) for d in message["drivers"]] for message in sent] == [
        [("D0001", 13.02), ("D0002", 13.0)], [("D0001", 13.03)]]
    assert load.read()["points_replaced"] == 1  # 4 positions came, 3 were sent
