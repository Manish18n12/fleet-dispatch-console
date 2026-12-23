# Progress

**Now:** all three phases work end to end on branch `phase-3/resilience`. Every required measurement is done.
**Open pull requests, to merge in this order (nothing is merged by the AI tool):** `phase-1/orders`, `phase-1/driver-live`, then `phase-2/ai`, `phase-3/polish`, `phase-3/resilience`.
**Next:** Manish checks the app by hand, records the voice, merges the pull requests in order, makes the repository public and submits.

**Blocked by:** nothing. The Groq run with 11 drivers ended without quota and is marked as not valid; Gemini runs both comparisons instead (decision 28).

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
| Wed 23 Dec 10:12 | A person drives, on the real stack with two browsers: take over, reject, accept, page reload while driving, picked up, delivered. Offer on the phone after 98 ms. Second tab wins and the first one says so. An offer nobody answers ends after 30.9 s. After the release the simulator drives again | `docs/screenshots/driver/` 1 to 9; `backend/tests/test_driver_socket.py` |
| Wed 23 Dec 10:17 | Click a driver: route and the last 30 minutes on real roads. Zone view with drivers and orders; same numbers as `/api/zones/summary` | `docs/screenshots/driver/10-…png`, `6b-zone-view.png`; `backend/tests/test_drivers_api.py` |
| Wed 23 Dec 10:12 | Latency measured again on this code, 50 drivers, 10x, 5 minutes: p50 223 ms, p95 342 ms, max 377 ms, 14,408 samples (before: p95 261 ms) | `docs/results/latency.json` |
| Wed 23 Dec 10:08 | Review of all of Phase 1: no serious problem, 5 medium ones, all fixed with tests. All tests: backend 382, simulator 59, web 204 | commit "Fix what the Phase 1 review found" |
| Wed 23 Dec 12:49 | Phase 2 review: serious findings fixed, each with a test: a false "nobody will be late", a late voice note that delayed the wrong order, offers that could run out only in the AI run | commit "Fix what the Phase 2 review found"; tests: backend 466, simulator 64, web 215 |
| Wed 23 Dec 13:22 | New look: the map fills the window, panels float over it, top 3 first, "Order 2" instead of O00002 | `docs/screenshots/polish/` (taken with a fake server); web 247 tests |
| Wed 23 Dec 13:40 | AI against rule, 40 orders, 10 drivers: **equal**, 14 of 40 on time, 670.1 km each. The AI chose all 40 drivers itself; only 14 decisions had a choice, and it took the nearest driver every time | `python scripts/compare_ai_vs_rule.py` → `docs/results/compare.json` |
| Wed 23 Dec 13:41 | 11 drivers chosen for a second comparison, from rule runs only, committed before the AI run | commit 30df149, `docs/results/choose_drivers.json` |
| Wed 23 Dec 13:45 | Zone borders: only thin lines between zones, each ends at the coast | `web/src/dispatcher/zoneGeometry.test.ts`; seen on the real stack |

## Choices made without asking (Wed night)
- Zones are four full-width strips, so the OMR strip also holds roads west of the real OMR (DECISIONS.md 12).
- No proposal got 4 of 5 votes, so the judge decided (DECISIONS.md 13).
- "Picked up" and "Delivered" ask first when the driver is more than 100 m away.
- Each GPS batch is saved before it is shown; events are read from the table (DECISIONS.md 8 and 11).
- The newest simulator run wins. The compose shift never ends (since `phase-1/orders`). Clear and start again: `docker compose restart simulator`.
- Low-accuracy points are saved but don't move the dot.
- Two unused files were removed (`web/src/HealthBanner.tsx`, `web/src/useHealth.ts`): the map page shows the connection itself.
- `test_skeleton.py` checks the seed data in the test database now, because live drivers drive outside the zones. The checks are the same.
| Wed 23 Dec 14:01 | Offline, on the real stack: driver offline (GPS, picked up, delivered and a note wait on the device) and dispatcher offline; signal lost again in the middle of the queue and the page reloaded; nothing lost, nothing twice, right order | `npm run check:offline`: 14 of 14 checks, `docs/results/offline.json`, `docs/screenshots/offline/` |
| Wed 23 Dec 14:01 | Found by that test and fixed: when the network dropped just after opening, the street map stayed empty without a message. Now the page says so and loads it again by itself | `tileRetry.test.ts`, `fleetMap.test.ts`, seen in Chrome; web 251 tests |
| Wed 23 Dec 16:09 | Offline check again, with Gemini reading the driver's note | `npm run check:offline`: 14 of 14 |
| Wed 23 Dec 16:15 | AI with Gemini only: copilot and notes worked at once. Suggestions were refused nearly always, because Gemini ranks every driver and not 3: fixed. Its waiting time for the limit of 15 requests a minute is now read too | backend 274 AI tests, simulator 68 |
| Wed 23 Dec 16:21 | AI against rule with Gemini, 40 own decisions in each run. 10 drivers: rule 14 on time, Groq 14, Gemini 13. 11 drivers: rule 19, Gemini 19. The AI does not win; why is in the files | `docs/results/compare.json`, `compare_11_drivers.json` |
| Wed 23 Dec 16:22 | Scale test counted "lost" positions that were only replaced by a newer one. The server counts them now, and every real loss is a failure | `backend/tests/test_load.py` |
| Wed 23 Dec 16:36 | Scale test until it broke: 6,400 drivers work (p95 1.0 s), 9,600 do not (p95 10.2 s). Saving GPS breaks first. 0 messages lost | `docs/results/scale.json` |
| Wed 23 Dec 16:43 | Latency measured again with the new design: p50 125, p95 267, max 338 ms | `docs/results/latency.json` |
| Wed 23 Dec 16:45 | Review against the brief: nothing serious, 5 medium. Fixed: a copilot answer may not say something false about a real order, a comparison run no longer deletes the others, README steps and numbers | `backend/tests/ai/test_ai_guard.py` |
| Wed 23 Dec 16:53 | Found while filming: a click between two close drivers took the one drawn on top. Now it takes the nearest one | `web/src/dispatcher/nearest.test.ts` |
| Wed 23 Dec 17:16 | A fresh clone from GitHub in an empty folder, without `.env`: `docker compose up --build` starts everything. Orders, suggestions, copilot and notes work with the labelled rule. The README's test commands pass there: backend 494, simulator 69, web 252 | run by hand in the clone |

## Choices made without asking (Wed afternoon)
- Phase 3 is one stack of branches: polish on top of `phase-2/ai`, resilience on top of polish.
- The comparison does not wait for real seconds any more. All 40 orders came out the same as in the 18-minute run.
- The zone lines lie under the water of the street map, so no coast line had to be drawn by hand. They are hidden where they cross a lake.

## Known gaps
- Three real copilot answers were checked: one was right, two were refused (one of them wrongly, fixed since). How often a true answer gets refused is not measured.
- The real AI has not been asked with the short name "Order 2"; the rule fallback understands it (tested).
- The first AI run of the comparison had no answer for the first 3 orders. The times fit a limit of 8 seconds per call while Groq was slow, but the server log was deleted, so this is not proven. The limit is 60 s in the comparison now, the simulator asks again, and warnings are saved with the result.
- One driver page test ("queues while the server is down") failed once and passed in every run since.
- Not tested with a screen reader or in real sunlight.
- Not tested: Firefox and Safari, a real phone and microphone, a tab hidden for a long time.
- The road graph has main roads only (DECISIONS.md 6).
- The ETA assumes a driver can turn around at once, so it can be a few minutes too early until pickup (DECISIONS.md 21).
- Rows in the order list move when their time changes, also while the mouse is over them. At 1366x768 about 5 rows fit; the rest scroll.
- Known limits of the driver page (phone clock, distance after a takeover, ETA to a clicked point): DECISIONS.md 21.
