# Progress

**Now:** orders work for real: create, list, cancel, assign, accept, reject, 30-second timeout, pickup, delivery and ETA, in the backend, the simulator and the browser (branch `phase-1/orders`). Pull requests 1 to 3 (skeleton, live map, design) are merged.
**Next (Wed, in this order):**
1. Driver click: route and the last 30 minutes. Zone view.
2. `/ws/driver` as in CONTRACTS.md §4.3 (`run_id`, `active_tab`, `control`, `clock`), then join the driver page.
3. Wire the AI: `road_eta`, copilot, suggestions, incidents, cache volume (`LLM_CACHE_DIR`). Needs a free key in `.env` for the first live call.

**Blocked by:** nothing.

| When | What works now | Proof (command or file) |
|---|---|---|
| Tue 22 Dec 23:50 | `CONTRACTS.md` reviewed and fixed; `DECISIONS.md` started | `CONTRACTS.md`, `DECISIONS.md` |
| Tue 22 Dec 23:56 | `docker compose up` starts db (5433), backend, web; schema + 4 zones + 50 drivers seeded; `/health` reads the DB (503 when DB is down) | `docker compose ps`; `curl localhost:8000/health` |
| Wed 23 Dec 00:35 | Simulator: Chennai road graph (2.3 MB), 3 scenarios, seeded and repeatable, dry-run mode; shared `road_speeds.json` | two dry runs with seed 42 byte-identical |
| Wed 23 Dec night | `docker compose down`, then `up --build`: db, backend, simulator and web start by themselves | exit 0, `/health` ok, web 200 |
| Wed 23 Dec night | Live map: 4 zones, 50 moving drivers, reconnects by itself after a backend restart (5.2 s) and a simulator restart (2.9 s), no console errors in normal use | `cd web; npm run check:resilience` → ALL PASSED; `docs/screenshots/live-map.png` |
| Wed 23 Dec night | GPS ingest: bad messages are refused, the server keeps running, history is saved | `backend/tests/test_gps_checks.py`, `backend/tests/test_live_api.py` |
| Wed 23 Dec night | Map latency, 50 drivers, 10x, 5 minutes: p50 154 ms, p95 261 ms, max 333 ms, 14,362 samples. Measured on the new design; the old one had p95 309 ms | `cd web; npm run measure:latency` → `docs/results/latency.json` |
| Wed 23 Dec night | A second simulator run stops the first one, so runs can't mix | started `scale_test` by hand: compose log says "Stopped: another simulator run was started" |
| Wed 23 Dec night | Driver page at 360 px, **fake server only**: take over, offer countdown, steps, note, offline queue, pause, reset | tests in `web/src/driver` |
| Wed 23 Dec night | AI services, **fake replies only**: client with cache/retry/fallback, copilot check, top 3, note to incident | 222 tests in `backend/tests/ai` |
| Wed 23 Dec 02:00 | The four zones cover every road point exactly once; the scenario orders are unchanged | `backend/tests/test_zones.py`, `simulator/tests/test_zones.py` |
| Wed 23 Dec 05:45 | New design on the map and the driver page; no frame over 20 ms with 50 drivers, still or panning | `docs/screenshots/design/` (before and after); all tests: backend 269, simulator 48, web 148 |
| Wed 23 Dec 05:45 | A street map tile that fails is asked for again (it left a blank strip at the bottom before) | `web/src/dispatcher/tileRetry.test.ts` |
| Wed 23 Dec 09:03 | Git history checked for secrets and private files (none); main and the phase-1 branches pushed to GitHub. Pull requests still to open: skeleton, live-map, design | `git ls-remote origin` |
| Wed 23 Dec 09:24 | 20 orders for one driver at once: one 200, 19 get 409, 19 still `created`. 20 drivers for one order: one wins. Accept against timeout: one wins. All 30 forbidden status jumps refused | `backend/tests/test_assignment_races.py`, `test_orders.py`; the tests fail when the protections are removed (DECISIONS.md 14) |
| Wed 23 Dec 09:32 | 31 real deliveries in the normal shift: ETA on accept off by 0.11 simulated minutes (median), worst 5.31; after pickup at most 0.16 | read from the events of the running stack |
| Wed 23 Dec 09:35 | Two browsers assign the same driver at the same moment: one 200, one 409 with a clear message. The order was delivered at 10:58, as predicted | `docs/screenshots/orders/` |
| Wed 23 Dec 09:40 | An offer nobody answers ends after 30.4 s on the real stack; the page still survives restarts | simulator stopped by hand; `npm run check:resilience` → ALL PASSED |

## Choices made without asking (Wed night)
- Zones are four full-width strips, so the OMR strip also holds roads west of the real OMR (DECISIONS.md 12).
- No proposal got 4 of 5 votes, so the judge decided (DECISIONS.md 13).
- "Picked up" and "Delivered" ask first when the driver is more than 100 m away.
- Each GPS batch is saved before it is shown; events are read from the table (DECISIONS.md 8 and 11).
- The newest simulator run wins. The compose shift never ends (since `phase-1/orders`). Clear and start again: `docker compose restart simulator`.
- Low-accuracy points are saved but don't move the dot.
- Two unused files were removed (`web/src/HealthBanner.tsx`, `web/src/useHealth.ts`): the map page shows the connection itself.
- `test_skeleton.py` checks the seed data in the test database now, because live drivers drive outside the zones. The checks are the same.

## Known gaps
- The driver page can't connect to the real backend: `/ws/driver` and `GET /api/drivers/{id}` don't exist.
- No real LLM was ever called. How often true answers get refused, and the switch from Groq to Gemini in the middle of a question, are unknown.
- Not tested with a screen reader or in real sunlight.
- Not tested: Firefox and Safari, a real phone and microphone, a tab hidden for a long time, a fresh clone.
- The road graph has main roads only (DECISIONS.md 6).
- The ETA assumes a driver can turn around at once, so it can be a few minutes too early until pickup (DECISIONS.md 18).
- Rows in the order list move when their time changes, also while the mouse is over them. At 1366x768 about 5 rows fit; the rest scroll.
- `/ws/driver` is missing, so the backend does not tell a taken-over driver's page about an offer yet.
