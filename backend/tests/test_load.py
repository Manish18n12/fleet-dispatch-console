"""The numbers of the scale test come from here."""

from fastapi.testclient import TestClient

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
