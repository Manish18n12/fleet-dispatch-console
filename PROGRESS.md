# Progress

**Now:** stopped for the night. Skeleton and simulator are committed on `phase-1/skeleton`.
**Next (Wed morning, in this order):**
1. Add a `simulator` service to `docker-compose.yml` (build `./simulator`, `--backend http://backend:8000`, `--scenario scenarios/normal_shift.json`, starts after backend `/health` is healthy), so `docker compose up` starts it too. It will fail on `/api/admin/reset` until step 2 exists; its retry loop handles that.
2. GPS ingest: `POST /api/admin/reset`, `/ws/ingest` (`clock`, `gps_batch`, `route`; ingest checks from CONTRACTS.md §4.1), write `drivers.last_loc` + `location_history`. Load `/roads/road_speeds.json` in the backend.
3. Live map: `/ws/dispatch` (hello, snapshot, `locations` every 250 ms), MapLibre map with zones and moving drivers, latency p50/p95 on the page.

**Known gaps:** simulator never run against the real backend; after startup a failed backend call is only logged and that driver drops its job; graph has main roads only (DECISIONS.md 6).
**Blocked by:** nothing

| When | What works now | Proof (command or file) |
|---|---|---|
| Tue 22 Dec 23:50 | `CONTRACTS.md` reviewed and fixed; `DECISIONS.md` started | `CONTRACTS.md`, `DECISIONS.md` |
| Tue 22 Dec 23:56 | `docker compose up` starts db (5433), backend, web; schema + 4 zones + 50 drivers seeded; `/health` reads the DB (503 when DB is down) | `docker compose ps`; `curl localhost:8000/health`; `backend/tests/test_skeleton.py` 2 passed |
| Wed 23 Dec 00:35 | Simulator built: Chennai road graph (2.3 MB), 3 scenarios, seeded and repeatable, dry-run mode; shared `road_speeds.json` | `simulator/.venv/Scripts/python -m pytest -q` → 44 passed; two dry runs with seed 42 byte-identical |
