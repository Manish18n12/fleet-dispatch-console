# Decisions

Key technical choices, what else we considered, and what we gave up. Newest at the bottom of each section.

## Stack

| Part | Choice | Considered instead | Trade-off |
|---|---|---|---|
| Backend | Python 3.11, FastAPI, asyncpg | Django Channels, Node | Async WebSockets and fast Postgres access with little code; asyncpg is raw SQL (no ORM), which keeps the assignment transaction easy to read. |
| Real-time | WebSockets | MQTT + Mosquitto | One protocol for browser and simulator, no broker to run. MQTT would suit real devices better. |
| Database | Postgres 16 + PostGIS in Docker (`postgis/postgis` image), host port 5433 | Supabase free tier | Works offline and in one `docker compose up`. Port 5433 because a local Postgres may hold 5432. |
| Roads | OSMnx road graph of Chennai saved as a file, NetworkX shortest path | OSRM container, pgRouting | Real roads, offline, same answer every run. Slower than OSRM for huge loads; fine for our size. |
| Map | React + Vite + MapLibre GL, OpenFreeMap tiles | Leaflet | Vector map handles many moving markers smoothly, no API key. |
| AI | Groq free tier, temperature 0, replies cached by input hash; Gemini fallback; labelled rule fallback with no key | Ollama, paid APIs | Free and fast. Small daily quota, so caching matters; caching also makes runs repeatable. |

## Design decisions (approved 22 Dec 2026)

### 1. "Online" is kept apart from driver `status`
- **Chosen:** `status` is only about work (`free`, `offered`, `busy`). Online means `last_seen` in the last 10 real seconds (frozen while the clock is paused).
- **Considered:** one `status` column that also has `offline`.
- **Trade-off:** one more thing to compute when reading a driver. In return, a dropped GPS signal can never change the value the assignment lock checks, so a driver whose signal drops mid-offer is not left half-assigned. Assign and suggest still check both: only online **and** free drivers.

### 2. One GPS update per driver per real second, even when sped up
- **Chosen:** at 10× speed each update moves `sim_ts` forward 10 s. The browser tab of a taken-over driver does the same.
- **Considered:** one update per *simulated* second (10 updates per real second per driver at 10×).
- **Trade-off:** the trail has a point every 10 sim seconds at 10× instead of every 1, which is still smooth on a city map. In return the load is 10× lower, "GPS every second" holds in real time, and the scale test measures driver count rather than speed-up.

### 3. Event IDs commit in order (advisory lock)
- **Chosen:** every transaction that writes an event takes `pg_advisory_xact_lock(42)` first. Events are pushed only after commit. On reconnect the server buffers live events, replays the missed ones, sends a snapshot with its own `last_event_id`, then the buffered events after that ID.
- **Considered:** a plain `bigserial` with no lock.
- **Trade-off:** event writes run one at a time. Order events are few (not GPS), so this costs almost nothing. Without it, transaction A can take ID 5, B take ID 6, B commit first, and a dispatcher who saw 6 would never get 5.

### 4. One order per driver, enforced by a unique index
- **Chosen:** `UNIQUE (driver_id) WHERE status IN ('assigned','picked_up')` on `orders`, plus one pending offer per driver on `assignments`. This is the second lock behind the conditional `UPDATE`.
- **Considered:** a `version` column on drivers (optimistic locking), and letting a driver carry several orders.
- **Trade-off:** drivers cannot batch orders, which a real fleet would want. In return the database itself refuses a double assignment even if the code has a bug, and the version column is not needed.

### 5. One road graph file, shared by simulator and backend
- **Chosen:** `simulator/data/chennai_graph.graphml` is mounted read-only into the backend at `/roads`. Both use shortest path by edge `length`.
- **Considered:** routing only in the simulator (backend asks it over HTTP), or an OSRM container.
- **Trade-off:** the graph is loaded into memory twice and the small load/shortest-path code exists in two places. In return the backend can give a taken-over driver tab its route and compute ETAs without depending on the simulator being up, and both sides get the same route lengths.

## Libraries and small choices (skeleton, 22 Dec)

| Choice | Why | Considered instead |
|---|---|---|
| `uvicorn` | Standard server for FastAPI. | hypercorn |
| `pydantic` | Validates every request body and WebSocket message (untrusted input). Comes with FastAPI. | hand-written checks |
| `react-router-dom` | Two pages in one app: `/` dispatcher, `/driver/:id` driver. | two separate Vite apps (double setup) |
| `pytest`, `pytest-asyncio`, `httpx` | Tests, including async DB checks and the 20-request race test. | unittest |
| Own tiny migration runner (`backend/app/db/migrate.py`) | Runs each `.sql` file once, recorded in `schema_migrations`. 25 lines, plain SQL that matches CONTRACTS.md. | Alembic (more to learn, generates Python), Docker init scripts (only run on an empty volume) |
| Vite server forwards `/api`, `/health`, `/ws` to the backend | The browser talks to one address, so no CORS setup and no backend URL baked into the build. | CORS on the backend |
| Versions pinned to releases at least two weeks old | Fresh releases sometimes break; pins make a fresh clone build the same. | latest |

## Simulator (23 Dec)

### 6. Road graph has main roads only
- **Chosen:** motorway, trunk, primary, secondary, tertiary, their `_link` roads and `unclassified`, largest strongly connected part. 2,937 junctions, 5,883 road pieces, 2.3 MB. Every zone has roads (North 655, Central 1,021, South 576, OMR 210 junctions).
- **Considered:** adding `residential` streets.
- **Why:** the free OpenStreetMap download server (Overpass) was full on both tries, and the file goes into git, so it must stay small (limit we set: 25 MB). Main roads are enough to show real road movement, routes and ETAs in a city.
- **Trade-off:** pickups and dropoffs snap to the nearest main-road junction, so the last few hundred metres of a real delivery are not driven, and some routes are a little longer than a local driver's. The same graph is used in both AI and rule runs, so the comparison stays fair. To try a denser graph later: `python scripts/build_graph.py --classes plus_residential` (check the size).

### 7. One road-speed file
- **Chosen:** `simulator/data/road_speeds.json`, read by the simulator and (through the same read-only mount) the backend.
- **Considered:** a speed table in the simulator code and a copy in the backend code.
- **Trade-off:** one small file to load at start. In return ETAs and real (simulated) arrival times can't drift apart because someone changed one copy.

## Live map libraries (23 Dec)

| Choice | Why | Considered instead |
|---|---|---|
| `maplibre-gl` | Draws the map, zones and moving drivers on the GPU, no API key. | Leaflet (slower with many moving markers) |
| `idb` | Tiny promise wrapper for IndexedDB, used by the driver page's offline queue. | raw IndexedDB (callback code), localStorage (blocks the page, no transactions) |
| `@fontsource-variable/overpass` | The road-sign font of the design, served from our own server, free (OFL). Its digits line up with `tabular-nums`. | a font from Google's servers (an outside call); the system font (looks like any other app) |
| `httpx` in the backend | Calls Groq and Gemini over plain HTTP with one timeout and retry policy. | two vendor SDKs |
| `vitest`, `jsdom`, `@testing-library/react`, `user-event`, `fake-indexeddb`, `ws` (dev only) | Web tests; `ws` runs a fake backend that follows CONTRACTS.md. | Jest (needs extra setup with Vite) |
| `@playwright/test` (dev only) | Real-browser checks of the map, using the installed Chrome. | checking only by hand |
| `web/src/contract.ts` | One set of TypeScript types for both pages, so they can't drift apart. | each page writing its own types |
| Backend DB tests create a throwaway database | Tests never touch the live demo data and can run while the simulator runs. | testing on the live database |

## AI services (23 Dec)

| Choice | Why | Considered instead |
|---|---|---|
| Groq `openai/gpt-oss-120b`, then Gemini `gemini-3.5-flash-lite` (names checked in both vendors' docs, 23 Dec) | Both free and both accept the same OpenAI-style JSON, so one small client covers them. Names can be changed in `.env`. | Groq's Llama models (shut down in August 2026 according to Groq) |
| Replies cached as small files when `LLM_CACHE_DIR` is set | A rerun gives the same answers and costs no quota, also after a restart. | a Redis container; memory only |
| The ID check rewrites loose forms ("driver 8" to `D0008`) and then checks them | Otherwise an invented driver could slip past a strict pattern. | checking only the exact pattern |
| Every other number, time and name in an answer must also come from the tool results | "D0007 and 44 are free" got past an ID-only check (found in review). Some true answers are refused too: one retry, then rejected. **Not caught:** a true number on the wrong thing ("9 free" when 9 are busy), lower-case invented names. "Nobody will be late" and "D0007 is free" are compared with the tool results since decision 23. | a longer list of ID patterns |
| Text written by people never goes to the copilot LLM | A voice note could contain instructions aimed at the model. | trusting the prompt to ignore them |

## Live map (23 Dec)

### 8. Save first, then broadcast
- **Chosen:** one transaction per GPS batch (check, update `drivers`, add `location_history`), then the points go to the pages in one group every 250 ms.
- **Considered:** broadcast first and save in the background.
- **Trade-off:** a slow database makes the map late. In return the map never shows a position the database lost, and the checks always use the true last position. With 50 drivers p95 is 267 ms. It is enough up to 6,400 drivers (decision 29).

### 9. What "latency" means here
- **Chosen:** time from the simulator writing the message to the browser receiving it, for every point (`docs/results/latency.json`). The dot starts moving at once and slides for 1.25 s, so it is fully at the new place about 1.5 s after sending at p95, inside the 2 s target.
- **Considered:** jumping to each new point, which looks bad; or reporting only server time, which hides part of the delay.
- **Trade-off:** smoothness costs up to 1.25 s of position lag. If the server falls more than one update behind, an older point is replaced by a newer one and never counted, so the scale test must also compare the number of samples with drivers × seconds.

### 10. The newest simulator run wins (`run_id`)
- **Chosen:** every reset creates a run ID. Messages from an older run are refused and that simulator stops by itself.
- **Considered:** telling people to stop the first simulator by hand.
- **Trade-off:** one more column and one more check per message. In return, forgetting one command can't silently mix two runs and spoil a measured result. The compose shift lasts one simulated day and then stops without clearing anything.

### 11. New events are read from the table four times a second
- **Chosen:** the live feed reads `events` after the last number it sent.
- **Considered:** each request handing its event straight to the open pages; Postgres `LISTEN/NOTIFY`.
- **Trade-off:** an event can be 250 ms late and there is one tiny query every 250 ms. In return only committed events are sent, always in order, and code that writes an event can't forget to send it.

### 12. Zones are four strips over the whole road area
- **Chosen:** North, Central, South and OMR each run across the full width of the road graph and share their borders. A test checks every road point.
- **Considered:** the earlier smaller boxes (drivers on western roads were in no zone); real district borders.
- **Trade-off:** the strips are simple, not true districts: the OMR strip also holds roads west of the real OMR. In return every driver and order always belongs to exactly one zone.

### 13. The design was chosen by a panel (docs/DESIGN.md)
- **How:** five AI agents (dispatcher, visual designer, motion engineer, driver, critic) each wrote a proposal with sources, criticised the others, improved their own, then voted, never for their own.
- **Votes:** dispatcher 2 (motion, driver), critic 1 (dispatcher), visual 1 (critic), motion 1 (visual), driver 0. Winning needed 4, so a sixth agent, the judge, decided.
- **Chosen:** the dispatcher's design: only an order that needs you stands out, as an Indian kilometre stone. A black-and-white road kerb measures time and distance.
- **Changed by the judge because any app could look like that:** dark header, colour legend, big "50" tile, green "Live" dot, rounded cards. Now: roads first on the map, one table set like a distance sign, zone boards, a kerb as map scale and countdown.
- **Trade-off:** four colours with one meaning each, so buttons and errors are plain ink. Under one type of colour blindness, green and red look close, so every state also has its own shape.

## Orders and assignment (23 Dec)

### 14. An assignment is two conditional updates in one transaction
- **Chosen:** `UPDATE ... WHERE status = 'free'` on the driver, then `UPDATE ... WHERE status = 'created'` on the order. 0 rows changed means 409 and a rollback. The unique index from decision 4 is the second net.
- **Considered:** read first and update later (wrong: another request fits in between); `SELECT ... FOR UPDATE` and then check in Python (correct, but one more round trip); a lock in the server's memory (breaks with two servers).
- **Checked:** we removed each protection from a copy of the code and ran the race tests. Without the "only if free" check the index still stopped the second assignment. Without both, or without the transaction, the tests failed.

### 15. The 30 seconds live in the database
- **Chosen:** `expires_at` is saved with the offer, and a job looks for old offers every 0.5 s. Accept and timeout both change the offer only if it is still `pending`.
- **Considered:** one timer in memory per offer.
- **Trade-off:** an offer can end up to half a second late. In return, a server restart can't leave a driver stuck as `offered`.

### 16. Positions carry no status
- **Chosen:** the page takes a driver's status only from the snapshot and the order events.
- **Considered:** keeping `status` in the position messages and comparing times.
- **Why:** a position read just before an assignment could arrive after the event and show the driver as free again. One source can't contradict itself.

### 17. ETA from the road graph, not from the speed of the driver
- **Chosen:** shortest road path and the shared speed table, set on assign, accept and pickup. `networkx` is new in the backend; it is the same library the simulator uses.
- **Considered:** OSRM (big download), the driver's own speed (jumps around with GPS errors).
- **Trade-off:** no traffic. Delays come from incidents. Between two steps the ETA does not change.
- Road names come from OpenStreetMap in a separate file (`road_names.json`), so the road graph, and with it every scenario, stayed exactly the same.
- **Checked:** 31 real deliveries in the normal shift (23 Dec). Half of the ETAs set on accept were within 0.11 simulated minutes, the worst was 5.31 minutes too early. After pickup, all were within 0.16 minutes.

### 18. A taken-over driver's messages are numbered, and each is done at most once
- **Chosen:** the page saves every GPS point and every tap on the device with a number, then sends it. The server saves the number and the step in one transaction and answers with the number. No answer: the page sends it again, and the server skips numbers it has done.
- **Considered:** plain REST calls (a lost reply leaves the page not knowing if "delivered" was saved); a random ID per message (safe for repeats, but says nothing about the order).
- **Detail:** the answer to a takeover carries the last number again, because the old tab may have sent more after the new tab connected. Items of a tab that is not in charge don't use up a number.
- **Trade-off:** items are handled one after another per driver. With one GPS point a second that is no limit.

### 19. Which tab is in charge lives in the server's memory
- **Chosen:** the database knows that a person drives (`controller`); the server's memory knows which tab. After a server restart the page says so again when it reconnects.
- **Considered:** a column with the tab's ID.
- **Trade-off:** it works with one backend process only. The dispatcher feed has the same limit, and one process is enough for this size.
- A takeover, a release and every item of one driver wait for each other. Without that lock a release in the middle of a takeover left the new tab with no control; a test shows it.

### 20. The zone view counts what the page already has
- **Chosen:** the dispatcher page counts drivers and orders per zone from its live data. `/api/zones/summary` has the same numbers for other users (the copilot reads the same SQL).
- **Considered:** asking the server every few seconds.
- **Why:** the zone view, the table and the order list can't show different numbers. Orders count in the zone they are delivered to, drivers in the zone they are in now.

### 21. Known limits
- The ETA does not know which way a driver is facing. It assumes they can turn around at once, but they first drive on to the next junction. So some ETAs are a few minutes too early until pickup, and then correct.
- The shift never ends, so `location_history` grows by about 50 rows a second. `docker compose restart simulator` empties it.
- There is no login anywhere: whoever reaches the server can reset it, assign orders or drive any driver. That is fine on a laptop, not on the internet.
- The accept countdown on the driver page uses the phone's clock. With a clock that is 30 s wrong, the page shows the wrong time left. The server's own timer still decides.
- For a pickup or drop-off clicked away from a crossing, a person arrives a little after the ETA (71 simulated seconds in our real run). The ETA ends at the nearest crossing, where simulated drivers stop.
- After a takeover in the middle of an order, `distance_m` counts only what the person drove, not what the simulator drove before.
- If the laptop sleeps while the driver page is offline, taps made after waking can carry a time in the future, and the server refuses them.
- For a taken-over driver, the road for the dispatcher's line is planned while the events lock is held (a few milliseconds).

## AI on real data (23 Dec)

### 22. A driver's note is saved first and read by the AI later
- **Chosen:** the note is saved with its number, the driver page gets its answer at once, and a job makes the incident within about a second or as soon as the AI answers. The note keeps the place and the order the driver had.
- **Considered:** asking the AI while the driver page waits. Its next GPS points would then wait too, up to 25 seconds.
- **Trade-off:** for a moment the note exists without an incident. A server restart in that moment loses nothing: the job goes on with the saved notes.

### 23. The words of the AI are compared with the numbers
- The first real run (`openai/gpt-oss-20b`) wrote "Shortest distance" about the driver who was farthest away. A review found that "Nobody will be late" passed the copilot check although the tool had returned late orders.
- **Chosen:** a reason that does not fit the numbers is replaced by plain facts, and the AI's ranking stays. In the copilot, "nobody is late" and "D0007 is free" must agree with the tool results.
- **Considered:** showing no reasons at all, or asking a second model to check the first (costs quota and can be wrong too).
- **Trade-off:** the check knows a list of words. An unusual sentence can still be wrong, so the page always shows the real minutes and kilometres beside it.

### 24. One road search for ten drivers
- **Chosen:** one search backwards from the pickup, in a thread. Ten drivers took at most 97 ms, and the live feed waited at most 42 ms.
- **Considered:** one search per driver, or straight-line distance (wrong at rivers and one-way roads).

### 25. How the AI and the rule are compared
- **Chosen:** 40 orders, 10 drivers, the clock stops while the backend thinks, one model only, and the run waits for free quota instead of using the rule. The scenario was fixed before any result was seen.
- An offer lives 30 real seconds even when the clock stands still. The first version could lose offers only in the AI run, so drivers now accept at once in both runs. We changed this before a single comparison had finished.
- `compare.json` lists everything that would make a run unfair in `problems`.

### 26. Known limits of the AI part
- Two drivers who report the same jam delay the orders there twice.
- Another provider or a cached reply can answer, so the page says "AI", not which model. The API says which one.
- Opening an order that needs a driver uses one call of the free quota. The same situation again comes from the cache.
- A true copilot answer is sometimes refused. We prefer that to an invented one.

### 27. A second comparison with 11 drivers (written before its AI run)
- **Why:** with 10 drivers only 14 of the 40 decisions had two or more free drivers. In the other 26 there was nobody to choose from, so that run says little about the AI. It stays published as it is.
- **How the number was chosen:** the smallest number of drivers where at least half of the decisions have a choice, found with the nearest-driver rule only: 10 drivers gave 14 of 40, 11 drivers gave 21 of 40 (`docs/results/choose_drivers.json`).
- **What stays the same:** the 40 orders, the seed, the AI prompt and the rule. Only the number of drivers changes.
- **Promise:** the AI had not been asked with 11 drivers when this was committed. The result is published whoever wins.

### 28. A second AI model for the comparison: Gemini (written before its runs)
- **Why:** Groq's free plan allows 100 requests a day for `openai/gpt-oss-120b`, and they were used up in the middle of the run with 11 drivers. The rule had to choose the last 13 drivers. That run stays in `compare_11_drivers.json` as `groq`, marked in `problems` as not valid.
- **What we do:** Gemini (`gemini-3.5-flash-lite`) runs both comparisons from the start, 40 decisions each, as the only model. The runs stand next to the rule run and the finished Groq run with 10 drivers. Every run and every decision names its model.
- **What we do not do:** finish the Groq run with Gemini. A mix of two models is a result for neither.
- **What changed in the code first:** Gemini ranks all drivers although it is asked for 3, and our check refused a list longer than 3. In a test, 6 of 6 answered requests with 4 or more free drivers were refused. Now the first three of a valid list count. One unknown or repeated driver anywhere still refuses all of it. The prompt, the orders and the rule are the same.
- **Promise:** the results are published whoever wins.
- **Result:** the AI does not win. 10 drivers: the rule and Groq 14 of 40 on time, Gemini 13. 11 drivers: the rule and Gemini 19 of 40.
- **Why:** for one order, the trip from pickup to drop-off takes the same time for every driver. So the nearest driver by road also has the most time to spare, and everything the AI is told points to the driver that the rule takes. Gemini chose someone else twice in 80 decisions. Once it changed nothing. Once (c40-03) it took a driver with 192 m less to drive but 0.4 minutes more, and four orders later one order was 0.8 minutes late.
- **What we would do next:** the AI looks at one order at a time, exactly like the rule. A better plan needs all waiting orders and soon-free drivers together, and that is a job for an optimiser (for example the Hungarian method), not for an LLM. In this app the AI is useful for its reasons, the copilot and the notes.
- **Limit of this test:** one scenario with one seed. A difference of one order is not a proof that one model is better than the other.

### 29. How many drivers one server holds
- **Result:** 6,400 drivers work (p95 1.0 s). With 9,600 the p95 is 10.2 s, over the limit of 2 s. Nothing was lost in any step (`docs/results/scale.json`).
- **What broke first:** saving GPS. One second of GPS from 9,600 drivers takes 1,024 ms to save, so the queue never gets empty again. The simulator had time left (316 of 1,000 ms), and the browser was not slower than a plain WebSocket.
- **Why we built it this way:** one batch after another keeps every driver's points in order without extra code, and 50 drivers need 8 ms.
- **What we would change, in this order:** (1) split a batch by driver over 4 connections: the order per driver stays right and more cores do work; (2) send the live position first and save the history in the background, which risks losing a second of history after a crash; (3) several servers with Redis pub/sub between them. We did not build these, because the brief asks for 50 drivers.
- **A mistake in our own test:** it first reported 369 and 740 lost positions. They were not lost. The server sends every 0.25 s and keeps only the newest position of each driver, so when two batches come close together the older one is replaced on purpose. The server now counts these (`replaced`), the numbers matched exactly, and a real loss makes the step fail.
- **Limit of this test:** everything ran on one laptop. The drivers had no orders, so it measures GPS and the live map, not dispatching.

### 30. A true ID in a false sentence (found in the last review)
- **Problem:** the copilot's check proved that every ID is real, but not that the sentence is true. "O00012 will be on time" passed for an order that will be late.
- **Chosen:** the check now also compares what a sentence says about an ID with the tool results: late or on time, delivered or picked up, and which driver has which order.
- **Trade-off:** it knows these kinds of sentences, not all of English. A false sentence written in a very unusual way can still pass. The facts on the page (order list, map) never come from the AI.
- **Known limit of the delay:** a driver reports 15 minutes before the pickup. The new time counts them again after the pickup, so it can be too late by the part already lost. Too late is safer than too early for a warning.
