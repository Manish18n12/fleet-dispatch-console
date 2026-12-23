# Contracts

The shapes every part of the system agrees on: database tables, REST calls, WebSocket messages,
scenario files and result files. **Change this file first**, then the code.

Order of authority: `docs/brief.txt` > this file > `PLAN.md`.

---

## 0. Shared rules

| Thing | Rule |
|---|---|
| Driver ID | `D` + 4 digits: `D0001` … `D9999` (5 digits allowed for the scale test). Regex `\bD\d{4,5}\b` |
| Order ID | `O` + 5 digits: `O00001`. Made by the server from a sequence. Regex `\bO\d{5}\b` |
| Zone ID | `Z-` + upper-case name: `Z-NORTH`, `Z-CENTRAL`, `Z-SOUTH`, `Z-OMR` |
| Incident ID | `I` + 5 digits: `I00001` |
| Points in JSON | `{ "lat": 13.08, "lng": 80.27 }` |
| Lines/polygons in JSON | GeoJSON, so coordinates are **`[lng, lat]`** |
| In the DB | `geography(Point/LineString/Polygon, 4326)` |
| `sim_ts` | Simulated time. ISO 8601 with offset, e.g. `2026-12-23T09:00:10+05:30`. Used for speed checks, trail, ETA, deadlines, on-time. |
| `sent_at` | Real wall-clock time when the message is **actually sent** on the socket (not when it was made or queued), **epoch milliseconds** (integer). Used for latency only. Never stored as a business time. |
| Online | A driver is online if `last_seen >= ref - 10 s`. `ref` is `now()`, or, while the clock is paused, the real time it was paused (`sim_clock.updated_at`). So a pause never makes drivers look offline. |
| Lock order | Every transaction locks in this order: **driver row(s) → order row(s) → events** (`pg_advisory_xact_lock(42)`). Several drivers or orders: lowest ID first. This prevents deadlocks. |
| Distances | metres (`_m`). Durations in minutes (`_min`) or seconds (`_s`), always in the name. |
| REST errors | `{"error": {"code": "driver_not_free", "message": "Driver D0007 is not free."}}` with a matching HTTP status |
| Untrusted input | Every REST body and WS message is checked with a Pydantic model. Bad input → 422 (REST) or `error` message (WS). SQL always uses parameters. |

### Runs
Every `/api/admin/reset` starts a new **run** with a new `run_id` (UUID). Order numbers and simulated time start again,
so anything left over from an earlier run (a second simulator, a phone that was offline) must not be applied to this one:
- **Simulator:** the reset answer has the `run_id`; it connects to `/ws/ingest?run_id=…`. When the run is not the
  current one any more, the server closes the socket with code **`4002`** and that simulator stops. The newest run wins.
  Without `run_id` (tests, tools) the connection belongs to the run that is current when it connects.
- **Driver tab:** `hello` has the `run_id`. When it differs from the one saved on the device, the tab empties its queue.

### The simulated clock
- The simulator owns the clock. It sends `clock` messages (§4.1); the server keeps the latest in `sim_clock` and sends it to every browser in `hello`.
- Browsers move the clock forward on their own at `speed`× between updates.
- Speed-up: **one GPS update per driver per real second**; at `speed = 10` each update moves `sim_ts` forward 10 s. (So "GPS every second" holds in real time.)
- The 30-second accept/reject window is **30 real seconds**, not simulated.
- The clock can be paused (`paused: true`), used by the AI-vs-rule run while it waits for the LLM.

---

## 1. Database (Postgres 16 + PostGIS)

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

-- One row. The latest simulated time the simulator reported.
CREATE TABLE sim_clock (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  sim_now     timestamptz NOT NULL,
  speed       real        NOT NULL DEFAULT 1,
  paused      boolean     NOT NULL DEFAULT false,
  scenario    text,
  seed        integer,
  run_id      uuid        NOT NULL DEFAULT gen_random_uuid(),  -- new on every reset (§0, "Runs")
  updated_at  timestamptz NOT NULL DEFAULT now()          -- real time
);

CREATE TABLE zones (
  id       text PRIMARY KEY,                               -- 'Z-NORTH'
  name     text NOT NULL,                                  -- 'North Zone'
  polygon  geography(Polygon, 4326) NOT NULL
);
CREATE INDEX zones_polygon_gix ON zones USING gist (polygon);

CREATE TABLE drivers (
  id             text PRIMARY KEY,                         -- 'D0001'
  name           text NOT NULL,
  status         text NOT NULL DEFAULT 'free'
                 CHECK (status IN ('free','offered','busy')),
  controller     text NOT NULL DEFAULT 'sim'
                 CHECK (controller IN ('sim','human')),   -- who sends GPS right now
  last_loc       geography(Point, 4326),
  last_sim_ts    timestamptz,                              -- sim time of last_loc
  last_seen      timestamptz,                              -- real time of last message (online/offline)
  route          geography(LineString, 4326),              -- planned path from last_loc on
  last_seq       bigint NOT NULL DEFAULT 0                 -- highest device seq applied (§4.3)
);
CREATE INDEX drivers_last_loc_gix ON drivers USING gist (last_loc);

CREATE TABLE location_history (
  id           bigserial PRIMARY KEY,
  driver_id    text NOT NULL REFERENCES drivers(id),
  sim_ts       timestamptz NOT NULL,
  loc          geography(Point, 4326) NOT NULL,
  accuracy_m   real NOT NULL,
  low_accuracy boolean NOT NULL DEFAULT false,             -- accuracy_m > 50: kept, but not used as last_loc
  source       text NOT NULL CHECK (source IN ('sim','device')),
  seq          bigint                                      -- only for source = 'device'
);
CREATE INDEX location_history_driver_ts ON location_history (driver_id, sim_ts DESC);

CREATE SEQUENCE order_no;
CREATE TABLE orders (
  id            text PRIMARY KEY DEFAULT 'O' || lpad(nextval('order_no')::text, 5, '0'),
  scenario_ref  text UNIQUE,                               -- id from a scenario file, so reruns can be matched
  pickup        geography(Point, 4326) NOT NULL,
  dropoff       geography(Point, 4326) NOT NULL,
  zone_id       text REFERENCES zones(id),                 -- zone that contains the dropoff
  pickup_label  text NOT NULL,                             -- nearest road name, see §2.1 "Labels"
  dropoff_label text NOT NULL,
  created_sim   timestamptz NOT NULL,
  deadline      timestamptz NOT NULL,                      -- sim time
  status        text NOT NULL DEFAULT 'created'
                CHECK (status IN ('created','assigned','picked_up','delivered','cancelled')),
  driver_id     text REFERENCES drivers(id),
  eta           timestamptz,                               -- sim time, includes incident delays
  delay_min     real NOT NULL DEFAULT 0,                   -- sum of incident delays on this order
  picked_up_sim timestamptz,
  delivered_sim timestamptz,
  distance_m    real,                                      -- driven by the driver for this order (set on delivery)
  CHECK (deadline > created_sim)
);
CREATE INDEX orders_status ON orders (status);
CREATE INDEX orders_pickup_gix ON orders USING gist (pickup);
-- Second lock: a driver holds at most one active order.
CREATE UNIQUE INDEX one_active_order_per_driver
  ON orders (driver_id) WHERE status IN ('assigned','picked_up');

CREATE TABLE assignments (
  id            bigserial PRIMARY KEY,
  order_id      text NOT NULL REFERENCES orders(id),
  driver_id     text NOT NULL REFERENCES drivers(id),
  source        text NOT NULL CHECK (source IN ('manual','ai','rule')),
  offered_at    timestamptz NOT NULL DEFAULT now(),        -- real time
  expires_at    timestamptz NOT NULL,                      -- offered_at + 30 real seconds
  responded_at  timestamptz,
  result        text NOT NULL DEFAULT 'pending'
                CHECK (result IN ('pending','accepted','rejected','expired'))
);
CREATE UNIQUE INDEX one_pending_offer_per_driver
  ON assignments (driver_id) WHERE result = 'pending';

CREATE SEQUENCE incident_no;
CREATE TABLE incidents (
  id                 text PRIMARY KEY DEFAULT 'I' || lpad(nextval('incident_no')::text, 5, '0'),
  driver_id          text NOT NULL REFERENCES drivers(id),
  type               text NOT NULL
                     CHECK (type IN ('traffic','accident','road_closed','vehicle_issue','weather','customer','other')),
  location_text      text,                                 -- as the LLM read it; may be null
  loc                geography(Point, 4326) NOT NULL,      -- driver position at the time
  expected_delay_min real NOT NULL CHECK (expected_delay_min BETWEEN 0 AND 240),
  raw_text           text NOT NULL,                        -- the voice note text, untrusted
  source             text NOT NULL CHECK (source IN ('llm','rule')),
  affected_order_ids text[] NOT NULL DEFAULT '{}',         -- the orders this incident delayed (§2.4)
  sim_ts             timestamptz NOT NULL
);

-- A note from a driver page, saved before the AI reads it. incident_id is null until then (§2.4).
CREATE TABLE voice_notes (
  id          bigserial PRIMARY KEY,
  driver_id   text NOT NULL REFERENCES drivers(id),
  text        text NOT NULL,
  loc         geography(Point, 4326) NOT NULL,             -- where the driver was when the note was saved
  sim_ts      timestamptz NOT NULL,
  incident_id text REFERENCES incidents(id),
  order_id    text REFERENCES orders(id)                   -- the order the driver had then
);

-- Every order/incident event, for live push and for replay after a dispatcher reconnects.
CREATE TABLE events (
  event_id   bigserial PRIMARY KEY,
  type       text NOT NULL,                                -- see §5
  payload    jsonb NOT NULL,
  sim_ts     timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

**Why `status` and "online" are separate:** `status` is about work (free/offered/busy) and is what the
assignment lock checks. Online/offline is just `last_seen` older than 10 real seconds. Mixing them would
let a dropped signal break an assignment.

**Event order rule:** a transaction that inserts into `events` first takes
`pg_advisory_xact_lock(42)`. This makes event IDs commit in order, so a dispatcher that has seen
event 6 can never later miss event 5. Events are pushed to dispatchers **after commit** only.

### 1.1 Assignment: only one wins

Only **online, free** drivers can be assigned (and only they can be suggested, §2.2).

```sql
BEGIN;
UPDATE drivers SET status = 'offered'
               WHERE id = $driver AND status = 'free' AND <online, §0>             RETURNING id;  -- 0 rows → 409 driver_not_free or driver_offline
UPDATE orders  SET status = 'assigned', driver_id = $driver
               WHERE id = $order AND status = 'created'                           RETURNING id;  -- 0 rows → 409 order_not_open
INSERT INTO assignments (order_id, driver_id, source, expires_at) VALUES (..., now() + interval '30 seconds');
SELECT pg_advisory_xact_lock(42);
INSERT INTO events (type, payload, sim_ts) VALUES ('order.assigned', ...);
COMMIT;   -- any 0-row update or unique-index error → ROLLBACK, nothing changed
```
The driver row is locked first (by its `UPDATE`), then the order, then events, as §0 says. Accept,
reject, timeout, pickup, deliver and incidents follow the same order. After a 0-row update the server
reads the driver once more only to pick the error code; the transaction is already lost.

Driver `status` moves: `free → offered` (assign) → `busy` (accept) → `free` (delivered).
`offered → free` on reject or timeout. A driver carries one order at a time.

Order `status` moves: `created → assigned → picked_up → delivered`.
`assigned → created` (driver_id, eta and delay_min cleared) on reject or timeout. `created → cancelled` by the dispatcher.
Every other jump is refused with 409 and changes nothing. `assigned` covers "offered" and "accepted"; pickup needs an
accepted order (driver `busy`), so a driver can't pick up an order before answering the offer.

### 1.2 Accept or timeout: only one wins

Accept, reject and timeout all lock the driver row first and then change the offer only **if it is still pending**
(`UPDATE assignments … WHERE result = 'pending'`). Whoever is second changes 0 rows and stops. The server checks for
expired offers every 0.5 s, so an offer ends 30 to 30.5 seconds after it was made. An accept that arrives after
`expires_at` is refused with `offer_expired`, also when the timeout has not run yet. No list of old offers is served.

### 1.3 ETA

`eta` = simulated time + road time left (§6.3 speeds, shortest path by length) + `delay_min`. Set on assign (to the pickup,
then to the dropoff), again on accept, and on pickup (to the dropoff). Cleared when the order goes back to `created`.
It stays as it is on delivery, so it can be compared with `delivered_sim`.

---

## 2. REST API (backend, port 8000, prefix `/api`)

| Method | Path | Body | 200 response | Errors |
|---|---|---|---|---|
| GET | `/health` (no prefix) | – | `{"ok": true, "db": true, "sim_now": "…"}` | 503 if DB down |
| GET | `/api/zones` | – | GeoJSON FeatureCollection, `properties: {id, name}` | |
| GET | `/api/zones/summary` | – | `[{zone_id, name, drivers: {free, offered, busy, offline}, orders: {created, assigned, picked_up, delivered, at_risk}}]` (`free`, `offered`, `busy` count online drivers only, so nobody is counted twice) | |
| GET | `/api/drivers` | – | `[Driver]` (§2.1) | |
| GET | `/api/drivers/{id}` | – | `Driver` + `current_order: Order\|null` | 404 |
| GET | `/api/drivers/{id}/trail?minutes=30` | – | `{"driver_id", "from_sim", "to_sim", "line": GeoJSON LineString\|null}` (sim time window, low-accuracy points left out; the line has no times per point; null with fewer than 2 points) | 404, 422 if minutes not 1–120 |
| GET | `/api/drivers/{id}/route` | – | `{"driver_id", "line": GeoJSON LineString\|null}` (the part of `drivers.route` still ahead of the driver) | 404 |
| GET | `/api/route?from=lat,lng&to=lat,lng` | – | `{"line": GeoJSON LineString, "distance_m", "duration_s"}` (road path and driving time with the speeds of §6.3, used by a taken-over tab, so it drives as fast as the ETA expects; starts at `from`, ends at `to`) | 422 `invalid_request` / `not_near_a_road` (more than 5 km from every crossing), 404 `no_path` |
| GET | `/api/orders?status=…` | – | `[Order]` | |
| POST | `/api/orders` | `OrderCreate` | `Order` (201) | 422 `invalid_request` / `deadline_passed` / `not_near_a_road` (more than 1 km from every road), 409 `scenario_ref_used` |
| POST | `/api/orders/{id}/assign` | `{"driver_id", "source": "manual"\|"ai"\|"rule"}` | `{"order": Order, "assignment_id", "expires_at"}` | 404 `order_not_found` / `driver_not_found`, **409** `driver_not_free` / `driver_offline` / `order_not_open` |
| POST | `/api/orders/{id}/accept` | `{"driver_id", "sim_ts"}` | `Order` | 404, 409 `offer_not_pending` / `offer_expired` |
| POST | `/api/orders/{id}/reject` | `{"driver_id", "sim_ts"}` | `Order` | 404, 409 `offer_not_pending` |
| POST | `/api/orders/{id}/pickup` | `{"driver_id", "sim_ts"}` | `Order` | 404, 409 `bad_status` |
| POST | `/api/orders/{id}/deliver` | `{"driver_id", "sim_ts", "distance_m"}` | `Order` | 404, 409 `bad_status` |
| POST | `/api/orders/{id}/cancel` | – | `Order` | 404, 409 `order_not_open` |
| POST | `/api/orders/{id}/suggestions` | `{"mode": "ai"\|"rule"}` | `Suggestions` (§2.2) | 404 `order_not_found`, 409 `order_not_open` |
| POST | `/api/incidents` | `{"driver_id", "text", "sim_ts"}` | `Incident` (201) + `affected_orders: [{order_id, old_eta, new_eta}]` (rules in §2.4) | 404 `driver_not_found`, 422 `invalid_request` (text 1–1000 chars) / `bad_sim_ts` |
| GET | `/api/incidents` | – | `[Incident]` | |
| POST | `/api/copilot` | `{"question"}` (1–500 chars) | `CopilotAnswer` (§2.3) | 422 |
| POST | `/api/admin/reset` | `{"scenario", "seed", "start", "speed", "drivers": [{id, name, lat, lng}]}` | `{"ok": true, "run_id": "…"}` – clears orders, assignments, incidents, events and history; replaces drivers with the given list (all `free`, `controller = 'sim'`, `last_sim_ts` = `start`, `last_seen` null so offline, `last_seq` 0); sets `sim_clock` to `start`. **Every simulator run calls this first**, so old `sim_ts` values never block new points. Order and incident numbers start at 1 again (same run, same IDs); `event_id` keeps counting up, so a page never sees an old event number twice. Open dispatcher pages get a fresh `hello` + `snapshot`; open driver tabs get a fresh `hello` (§4.3). | 422 |
| GET | `/api/admin/load` | – | `{points_received, points_moved, points_refused, points_replaced, batches, db_write_ms_p50, db_write_ms_p95}` since the last reset, for the scale test (§7) | |

The driver page and the simulator call the **same service functions** for accept/reject/pickup/deliver.
The simulator uses REST; the driver tab uses its WebSocket queue (§4.3).

### 2.1 Shapes

```jsonc
// Driver
{ "id": "D0007", "name": "Arun K", "status": "busy", "controller": "sim",
  "online": true, "loc": {"lat": 13.08, "lng": 80.27}, "sim_ts": "…", "zone_id": "Z-CENTRAL",
  "current_order_id": "O00012" }

// OrderCreate (dispatcher form or simulator)
{ "pickup": {"lat": …, "lng": …}, "dropoff": {"lat": …, "lng": …},
  "deadline": "2026-12-23T10:15:00+05:30",       // sim time, must be after sim_now
  "scenario_ref": "c40-07" }                      // optional

// Order
{ "id": "O00012", "status": "assigned", "pickup": {…}, "dropoff": {…}, "zone_id": "Z-NORTH",
  "pickup_label": "Anna Salai (Mount Road)", "dropoff_label": "Velachery Main Road",
  "created_sim": "…", "deadline": "…", "driver_id": "D0007", "eta": "…", "delay_min": 0,
  "at_risk": false,                               // see "At risk" below
  "picked_up_sim": null, "delivered_sim": null, "distance_m": null,
  "offer": {"assignment_id": 31, "expires_at": "…"} | null }

// Incident
{ "id": "I00003", "driver_id": "D0007", "type": "traffic", "location_text": "Anna Salai flyover",
  "loc": {…}, "expected_delay_min": 15, "raw_text": "…", "source": "llm", "sim_ts": "…",
  "affected_order_ids": ["O00012", "O00017"] }    // also in the snapshot, so it survives a page reload
```

**Labels.** `pickup_label` and `dropoff_label` are the name of the nearest named road in our road graph
(`simulator/data/road_names.json`, from OpenStreetMap), at most 500 m away. Without one: the name of the zone.

**At risk.** Only open orders (`created`, `assigned`, `picked_up`): `at_risk` = the later of `eta` and the simulated time
is past `deadline`. So an order with no driver has no ETA and becomes at risk when its deadline has passed. The value is true
at the moment the JSON is made; a page that stays open checks the same rule against its own clock.

**Times from drivers.** `sim_ts` in accept, reject, pickup and deliver may be old (an offline phone), but not far in the
future (same limit as GPS, §4.1), not before the order was created, and for deliver not before the pickup: 422 `bad_sim_ts`.

### 2.2 Suggestions

```jsonc
{ "order_id": "O00012",
  "source": "llm" | "rule" | "rule_fallback",    // rule_fallback = LLM was asked but failed; shown as a label
  "model": "openai/gpt-oss-120b" | null,         // which model ranked them; null when the rule did
  "suggestions": [
    { "rank": 1, "driver_id": "D0007", "eta_to_pickup_min": 6.5, "distance_to_pickup_m": 2100,
      "deadline_slack_min": 22, "reason": "Closest free driver, 22 min of slack." }
  ] }                                             // up to 3; every driver_id is one of the 10 candidates sent to the LLM
```

A reason must fit the numbers: "closest" only for the driver with the smallest road time or distance, and no number that
is not this driver's own. If it does not fit, the AI's rank stays and the reason is replaced by the rule's sentence.

Candidates are **online, free** drivers only (the 10 nearest by PostGIS KNN). None → `suggestions: []`.
`mode: "rule"` = nearest online free driver by road ETA (this is the "nearest driver" baseline).

### 2.4 Which orders an incident affects

1. Always: the order the driver had when they reported it, if it is still open and still theirs.
2. Only for `traffic`, `accident`, `road_closed`, `weather`, and only while `sim_ts + expected_delay_min` is not over: also every other active order whose
   driver's **remaining route** (`drivers.route`) passes within 500 m of the incident
   (`ST_DWithin` on the part of the route from the driver's position to its end: a driver who has already passed the place
   is not delayed).
3. `vehicle_issue`, `customer`, `other`: rule 1 only.

Each affected order gets `delay_min += expected_delay_min`, a new `eta` (old `eta` + the delay), and an
`order.eta_updated` event. The incident, all new ETAs and all events are saved in one transaction.

**Notes from the driver page.** The AI can need many seconds, and the driver's GPS must not wait for it. So the
server saves the note in `voice_notes` together with its `seq`, sends the ack, and makes the incident in the
background. Incident and `voice_notes.incident_id` are saved in one transaction, so a note gives exactly one incident.
Notes without an incident are done after a server restart. `POST /api/incidents` does the same work and waits for it.

### 2.3 Copilot

```jsonc
{ "answer": "Two drivers in North Zone will miss their deadline: D0003 (O00004, 12 min late) and …",
  "ids": { "drivers": ["D0003"], "orders": ["O00004"], "zones": ["Z-NORTH"] },
  "tool_calls": [ {"name": "orders_at_risk", "args": {"zone_id": "Z-NORTH"}} ],
  "source": "llm" | "rule_fallback" | "rejected",
  "sim_now": "…" }
```

**Guardrail:** every ID matching the §0 regexes in `answer` must appear somewhere in this turn's tool
results. Every other number must be part of a known ID or a value from the tool results (counts of returned rows
included), and an answer about drivers or orders needs a tool that returned data about them. "Nobody will be late" and "D0007 is free" are compared with what the tools said. If not, retry once with a note to the LLM; if it fails again, return `source: "rejected"` and
`answer: "I couldn't answer that from live data."`. The LLM never gets raw user text other than the question.

Copilot tools (inputs are validated; outputs are plain JSON from SQL):

| Tool | Args | Returns |
|---|---|---|
| `zone_summary` | `zone_id?` | same as `/api/zones/summary` |
| `drivers_in_zone` | `zone_id`, `status?` (`free`, `offered`, `busy`, `offline`) | `{total, shown, drivers: [{id, name, status, online, zone_id, current_order_id}]}` |
| `orders_at_risk` | `zone_id?` (the order is delivered there, or its driver is there now) | `{zone_id, total, shown, orders: [{order_id, driver_id, zone_id, driver_zone_id, eta, deadline, late_by_min}]}` |
| `driver_details` | `driver_id` | `Driver` + `current_order` + `last_incidents` (3, without the text people wrote) |
| `order_details` | `order_id` | `Order` |
| `list_zones` | – | `[{id, name}]` (lets the LLM map "North Zone" → `Z-NORTH`) |

Lists hold at most 25 rows (`shown`) and always give the real `total`, because of the LLM's small token quota.

---

## 3. LLM output shapes (checked before use)

```jsonc
// Voice note → incident
{ "type": "traffic", "location_text": "near Anna Salai flyover" | null, "expected_delay_min": 15 }
// Suggestion ranking
{ "ranking": [ {"driver_id": "D0007", "reason": "≤ 140 chars"} ] }   // 1–3 items, IDs from the candidate list only; a bad reason is replaced (§2.2), missing places are filled by the rule
```

Anything else → rule fallback, labelled. All LLM calls use temperature 0 and are cached by a hash of
(model, messages, tools), so the same scenario and seed give the same result.

---

## 4. WebSockets

Every message is JSON with a `type` field. Unknown types get `{"type": "error", "code": "unknown_type"}`.

### 4.1 `/ws/ingest?run_id=…`: simulator ↔ server

Simulator → server:
```jsonc
{ "type": "clock", "sim_now": "…", "speed": 10, "paused": false, "scenario": "normal_shift", "seed": 42 }
{ "type": "gps_batch", "sim_ts": "…", "sent_at": 1766400000000,
  "points": [ {"driver_id": "D0001", "lat": …, "lng": …, "accuracy_m": 8, "speed_mps": 7.2, "heading": 90} ] }
  // a driver missing from a batch = signal drop. Points for drivers with controller = 'human' are ignored.
{ "type": "route", "driver_id": "D0001", "line": GeoJSON LineString, "purpose": "to_pickup"|"to_dropoff"|"wander" }
```
Server → simulator:
```jsonc
{ "type": "control", "driver_id": "D0007", "controller": "human"|"sim", "loc": {…} }  // on "sim": resume from loc.
  // Also sent for every driver when a simulator connects, in case it missed a change. A repeat changes nothing.
{ "type": "offer", "order_id": "O00012", "driver_id": "D0001", "pickup": {…}, "dropoff": {…}, "expires_at": "…" }
{ "type": "offer_closed", "order_id": "O00012", "driver_id": "D0001", "result": "expired"|"cancelled" }
```

**Ingest checks:** a point is dropped if it implies > 150 m/s since the driver's last point (measured
with `sim_ts`). A point with `accuracy_m > 50` is stored with `low_accuracy = true` but does not move
`last_loc`. A point older than `last_sim_ts` goes to history only.
- The first point after a reset is measured from the start position given in the reset, at the run's start time.
- A time gap under 1 s counts as 1 s, so two points with the same `sim_ts` don't divide by zero.
- A point that is not valid (missing field, latitude over 90, `NaN`) is refused on its own; the good points in the
  same batch are kept. Refused points change nothing, not even `last_seen`.
- A batch whose `sim_ts` is far ahead of the simulated clock (more than 60 s + 5 real seconds' worth) is refused:
  one wrong date would otherwise make every later point look old.
- Points for unknown drivers are refused. Refusals are reported as
  `{"type": "error", "code": "bad_message"|"bad_points"|"sim_ts_in_future"|"unknown_type"|"server_error", "message": "…"}`
  and the socket stays open.
- `clock` with `paused: true` sent again while already paused keeps `sim_clock.updated_at`, because "online" (§0) is
  measured from the moment the pause began.

### 4.2 `/ws/dispatch?last_event_id=N`: server → dispatcher

On connect the server does these steps **in this order**, so no event is lost in the gap:

1. **Subscribe and buffer.** Join the live event feed, but hold live events in a buffer for this page.
2. **Replay.** In one `REPEATABLE READ` transaction: read every event with `event_id > N`
   (only if `N` was sent), and the snapshot data. `S` = the highest `event_id` that transaction can see.
3. Send `hello`, then the replayed events oldest first, then the `snapshot` carrying `last_event_id: S`.
4. **Flush.** Send buffered events with `event_id > S` (drop the rest: the snapshot already has them),
   then stop buffering and send live.

Because event IDs commit in order (§1), every event is either `<= S` (in the snapshot) or `> S`
(in the buffer or live), never neither.

```jsonc
{ "type": "hello", "sim_now": "…", "speed": 10, "paused": false }
{ "type": "event", … }          // replay, event_id in (N, S]
{ "type": "snapshot", "last_event_id": 812, "drivers": [Driver], "orders": [Order], "incidents": [Incident] }
```
Then live:
```jsonc
{ "type": "locations", "server_sent_at": …,                // every 250 ms, only changed drivers
  "drivers": [ {"id": "D0001", "lat": …, "lng": …, "sim_ts": "…", "sent_at": …, "backlog": false} ] }
{ "type": "event", "event_id": 813, "event_type": "order.assigned", "sim_ts": "…", "payload": {…} }
{ "type": "clock", "sim_now": "…", "speed": 10, "paused": false }   // each time the simulator sends one
{ "type": "ping" }                                                 // every 5 s, also when no simulator runs
```
**`locations` carries no status.** Positions and events travel separately, so a position read just before an assignment
could arrive after `order.assigned` and show the driver as free again. A driver's `status` therefore comes from one place
only: the `snapshot`, then the order events after it (§5, last column); `controller` likewise from `driver.control`.

`ping` lets the page notice a dead connection: 15 s with no message at all means reconnect. If no `clock` came for
5 real seconds the page stops moving its simulated clock.
After `/api/admin/reset` every open page gets a new `hello` and `snapshot` on the same socket. A `snapshot` always
replaces everything the page holds, including its `last_event_id`, even when the new number is lower.
A page that reads too slowly (100 unsent messages) is closed with code `1013`; it reconnects and gets a new snapshot.
The page measures latency as `Date.now() - sent_at` per driver and shows p50/p95.
Points with `backlog: true` (offline points synced later, §4.3) are **left out** of the latency numbers.
The page keeps the highest `event_id` it has applied (from events and from `snapshot.last_event_id`)
and sends it as `last_event_id` on reconnect. Applying an event twice must be harmless (events carry
the full new object).

### 4.3 `/ws/driver/{driver_id}`: driver tab ↔ server

Tab → server, not queued:
```jsonc
{ "type": "takeover", "tab_id": "…" }   // controller → 'human'; simulator stops this driver. tab_id: a random UUID per page load
{ "type": "release" }                   // controller → 'sim'; simulator continues from last_loc
```
The server answers both with `control`. The tab stays in "releasing" until it hears `controller: "sim"` (in `control`
or in a `hello`), and sends `release` again after a reconnect, so a lost message can't leave a driver with nobody driving.
A dropped connection does **not** release the driver (that is the offline test). Only `release` does.
A `release` while the driver has an accepted order is refused with `error` / `order_active`: the simulator could not finish
that order. If an offer is still open at the release, the simulator gets it.
If the server can't save an item (database down) it sends no ack and closes the connection, so the tab reconnects and
sends the item again. An unknown driver is closed with code `4404`, and the tab does not try again.
**Route.** For a taken-over driver the server sets `drivers.route` itself: to the pickup on accept, to the dropoff on
pickup, empty after delivery.

**One active tab per driver.** When a new tab sends `takeover`, the server sends the old tab
`{"type": "replaced", "message": "This driver was taken over in another tab."}` and closes it with
code `4001`. The old tab shows that message and does **not** reconnect on its own.
A tab that was offline can't get `replaced`. So `hello.active_tab` names the tab in charge (null when the server knows
none, for example after a restart). If it is another tab, this one behaves as if it had got `replaced`: it does not take
the driver back, does not send its queue, and tells the driver which order steps and notes were not sent.

**Reset.** A reset sets `controller` to `sim` for everyone. Open tabs get a new `hello` with the new `run_id` on the same
socket and stop driving. A queued item is acked `rejected` with `not_taken_over` while the controller
is `sim`, or when it comes from a tab that is not the one in charge. A tab that only disconnects stays `active_tab`.

Tab → server, **queued on the device** (IndexedDB) and sent in `seq` order:
```jsonc
{ "type": "queued", "seq": 57, "sent_at": …, "sim_ts": "…", "backlog": false,
  "item": { "kind": "gps", "lat": …, "lng": …, "accuracy_m": 5 }
        | { "kind": "accept" | "reject" | "picked_up", "order_id": "O00012" }
        | { "kind": "delivered", "order_id": "O00012", "distance_m": 4200 }
        | { "kind": "voice_note", "text": "…" } }
```
`seq` is per driver, goes up by 1, never reused. The tab keeps its highest `seq` in IndexedDB.
**Next `seq` = max(highest local seq, `hello.last_seq`) + 1**, so a new tab or a cleared browser
never reuses a number the server already applied.
`sent_at` is filled in at the moment the item is written to the socket, not when it was queued.
`backlog: true` when the item was created while offline or waited in the queue more than 1 s; the
server passes it on (§4.2) so these points stay out of the latency numbers.
Server: if `seq <= drivers.last_seq` → `duplicate`, nothing changes. Otherwise apply, set
`last_seq = seq` in the same transaction, and ack. Messages on one connection are handled one at a time.
The tab deletes an item from its queue only after its ack.

Server → tab:
```jsonc
{ "type": "hello", "driver": Driver, "current_order": Order|null, "pending_offer": Offer|null,
  "last_seq": 56, "run_id": "…", "active_tab": "…"|null,
  "sim_now": "…", "speed": 10, "paused": false }   // tab drops queued items with seq <= last_seq
{ "type": "ack", "seq": 57, "result": "applied"|"duplicate"|"rejected", "error": {code, message}|null }
{ "type": "offer", "order_id": "O00012", "pickup": {…}, "dropoff": {…}, "deadline": "…", "expires_at": "…" }
{ "type": "offer_closed", "order_id": "O00012", "result": "expired"|"cancelled" }
{ "type": "order", "order": Order }               // ETA or status changed
{ "type": "control", "controller": "human"|"sim", "last_seq": 56 } // answer to takeover and release
  // The tab numbers its first item after this last_seq, not the one in hello: the old tab may have sent more since.
{ "type": "clock", "sim_now": "…", "speed": 10, "paused": false }  // as in §4.2; paused: no movement, sim_ts stands still
```
`Order.offer` is null once the driver has accepted. Every handled item raises `last_seq`, also a `rejected` one, so it is
never tried twice. The one exception is `not_taken_over`: it does not raise `last_seq`, or a late message from an old tab
could use up a number that the tab in charge needs, and that tab's step would be lost as a "duplicate". A GPS point dropped by the checks (§4.1) is acked `applied`: the driver can do nothing about it.
A queued `accept` that arrives after `expires_at` is acked `rejected` with `offer_expired`.

---

## 5. Event types (`events.type`)

| Type | Payload | Driver status after it |
|---|---|---|
| `order.created` | `Order` | – |
| `order.assigned` | `Order` (with `offer`) | `driver_id` → `offered` |
| `order.accepted` | `Order` | `driver_id` → `busy` |
| `order.rejected` | `Order` (back to `created`, so its `driver_id` is null) + `previous_driver_id` | `previous_driver_id` → `free` |
| `order.offer_expired` | same as `order.rejected` | `previous_driver_id` → `free` |
| `order.picked_up` | `Order` | `driver_id` stays `busy` |
| `order.delivered` | `Order` (`delivered_sim`, `distance_m`) | `driver_id` → `free` |
| `order.cancelled` | `Order` | – |
| `order.eta_updated` | `{order_id, old_eta, new_eta, delay_min, incident_id}` | – |
| `incident.created` | `Incident` | – |
| `driver.control` | `{driver_id, controller}` | – |

GPS points are **not** events (too many). After a reconnect the `snapshot` gives current positions.

---

## 6. Scenario file (`simulator/scenarios/*.json`)

```jsonc
{
  "name": "compare_40_orders",
  "seed": 42,
  "start": "2026-12-23T09:00:00+05:30",            // sim time at tick 0
  "duration_min": 240,                              // sim minutes
  "speed": 10,
  "drivers": { "count": 10, "start": "random_on_graph" },   // or a list of {id, lat, lng}
  "noise": { "drop_rate": 0.02, "bad_reading_rate": 0.03, "bad_reading_m": [20, 80] },
  "driver_behaviour": { "auto_accept": true, "accept_delay_s": [2, 8], "reject_rate": 0.0 },
  "idle": "wander" | "park",                        // what a driver with no order does
  "lockstep": false,                                // true: wait for every backend reply before the next tick
  "dispatch": "none" | "rule" | "ai",               // who assigns scenario orders; "none" = humans
  "orders": [
    { "ref": "c40-01", "at_min": 3, "pickup": {"lat": …, "lng": …}, "dropoff": {…}, "deadline_min": 35 }
  ]
}
```
**`at_min` and `deadline_min` are both minutes after the scenario `start`**, not after the order is
created. Example: `start` 09:00, `at_min: 3`, `deadline_min: 35` → order created at 09:03, deadline
09:35 (32 minutes to deliver). Always `deadline_min > at_min`.
Run: `python -m sim --scenario scenarios/normal_shift.json [--drivers 50] [--speed 10] [--seed 42]`.
Flags override the file. Same file + same seed → same driver starts, same noise, same orders.
**Every run starts with `POST /api/admin/reset`** (§2) before the first tick.

Road graph: one file, `simulator/data/chennai_graph.graphml`. The simulator reads it from its own
folder; docker-compose mounts `./simulator/data` **read-only** into the backend at `/roads`
(env `ROAD_GRAPH_PATH=/roads/chennai_graph.graphml`, speeds in `/roads/road_speeds.json`, §6.3, road names in
`/roads/road_names.json`, §2.1). The backend uses it for `/api/route` and ETAs.
Shortest path by edge `length` in both, so route lengths match.

### 6.1 Dispatching scenario orders (`dispatch` = `rule` or `ai`)
Each tick, while there is a waiting (`created`) order and an online free driver: take the **oldest
waiting order** (by `created_sim`, then ID), call `/suggestions` with that mode, assign rank 1.
No suggestion → the order waits for the next tick.

### 6.2 The AI-vs-rule comparison (`compare_40_orders.json`)
Both runs use exactly the same rules; only `dispatch` differs:
- `idle: "park"`: a driver with no order stays where it is.
- Waiting orders are served oldest first (§6.1).
- `lockstep: true`: the simulator sends `clock` with `paused: true`, waits for **every** backend reply
  (suggestions, assign, accept, pickup, deliver), then `paused: false` and the next tick.
  So a slow LLM never costs simulated time. Each tick also waits until `/health` shows its `sim_now`: the socket is read
  in order, so then the GPS of the last tick is saved too. With `--fast` the next tick follows at once.
- If the AI does not answer, the simulator asks again (6 times in all) before it takes the rule's driver.
- In the AI run the simulator also asks for the rule's suggestion at the same moment, only to write down who was nearest.
- `total_km` = sum of the **road-route lengths** of every leg driven (to pickup, then to dropoff),
  from the road graph, not from noisy GPS. The same number is sent as `distance_m` on deliver.

- An AI run uses one model only (`LLM_PROVIDERS=groq` or `gemini`; the script's `--runs`) and waits for the free quota instead of giving up
  (`LLM_MAX_WAIT_S`, `LLM_TOTAL_TIMEOUT_S`), so another model or the rule does not quietly answer for it. If one did, `problems` says so and the run does not count.
- A driver accepts in the same moment the order is assigned, in both runs. An offer lives 30 **real** seconds, so it could
  run out while the paused simulator waits for the AI to rank the next order. `offers_expired` must be 0.
- On time: `delivered_sim <= deadline`. `avg_late_min`: mean of (delivered - deadline) over the **late** orders only;
  `total_late_min` is their sum. An order not delivered when the run ends counts as late until the end of the run.

### 6.3 Road speeds: one file for everyone
`simulator/data/road_speeds.json` (in the backend: `/roads/road_speeds.json`, same read-only mount):
```json
{ "unit": "km/h", "default": 20,
  "by_highway": { "motorway": 40, "trunk": 40, "primary": 35, "secondary": 30, "tertiary": 25,
                  "unclassified": 20, "motorway_link": 25, "trunk_link": 25, "primary_link": 25,
                  "secondary_link": 25, "tertiary_link": 25 } }
```
Speed of an edge = `by_highway[edge.highway]`, else `default` (also when OSM merged several classes
into one edge). The simulator moves drivers at these speeds and the backend's ETA uses the same file,
so an ETA matches when the simulated driver really arrives. Nobody hard-codes speeds in code.

### 6.4 How the simulator reads the rest of this contract
1. **Drivers list:** `drivers` is `{"count": N, "start": "random_on_graph"}` or a list of `{id, lat, lng}` (also accepted as `drivers.start`); `--drivers N` cuts a list down to N, and N larger than the list is an error.
2. **Free and online:** the simulator tracks "free" for its own drivers only; for dispatch it trusts the backend's `/suggestions` list and a 409 on assign.
3. **Offer arrives twice:** in dispatch mode the offer comes in the assign reply and as a WS `offer`; the first one is used, the second ignored. Lockstep does not wait for the WS copy.
4. **Takeover:** on `control` (to `human` or back to `sim`) the simulator forgets that driver's offer and job and treats it as idle at `loc`. The server state is the truth.
5. **Early ticks:** before the first `gps_batch` no driver is online, so `/suggestions` can be empty; the order simply waits for the next tick.
6. **No acks on `/ws/ingest`:** the server sends no reply to a good `gps_batch`, `route` or `clock`; the simulator expects none and ignores `error` messages.
7. **When a run ends:** at `duration_min`, or earlier when every scenario order is finished, but only if the simulator dispatches (`dispatch` = `rule` or `ai`). With `dispatch: none` people are working, so the shift runs its full length.
8. **`--keep-running`:** the run has no end. After `duration_min` and after the last scenario order, drivers keep driving and taking orders until the simulator is stopped. The compose shift uses it.
9. **A lost reply:** if the backend can't be reached (or answers 5xx) when a driver arrives, the simulator sends the pickup or delivery again on the next tick.

---

## 7. Result files (`docs/results/`, written only by real runs)

```jsonc
// latency.json
{ "run_at": "…", "drivers": 50, "speed": 10, "duration_s": 300, "samples": 15000, "p50_ms": …, "p95_ms": …, "max_ms": …,
  "negative_samples": 0,     // points "received before they were sent": above 0 means the two clocks disagree
  "console_errors": 0 }

// compare.json
{ "run_at": "…", "scenario": "compare_40_orders", "seed": 42, "drivers": 10, "orders": 40,
  "runs": {              // "rule", "groq", "gemini": who chose. Every run has its own model and time
    "rule": { "model": null, "on_time": 31, "late": 9, "on_time_pct": 77.5, "total_km": 182.4, "avg_late_min": 6.1,
              "run_at": "…", "problems": [],        // anything here means: not a fair run
              "total_late_min": 54.9, "offers_expired": 0, "not_delivered": 0, "with_a_choice": 11,   // decisions with 2 or more free drivers
              "not_nearest": 0, "ai_warnings": [],  // from the server log, only what the AI services say
              "decisions": [ {"ref", "order_id", "driver_id", "source", "model", "free_drivers", "not_nearest",
                              "chosen", "nearest"} ],   // both: driver_id, eta_to_pickup_min, distance_to_pickup_m, deadline_slack_min, reason
              "orders": [ {"ref", "order_id", "driver_id", "late_min", "km", "delivered"} ] },
    "groq": { "model": "openai/gpt-oss-120b", "on_time": …,  "late": …, "on_time_pct": …,    "total_km": …,     "avg_late_min": …, "fallback_decisions": 0 } },   // rank-1 choices of the ai run that the rule made, because the AI failed
  "why": "…" }

// compare_<N>_drivers.json: the same, with N drivers. choose_drivers.json: how N was found, with the rule only
{ "run_at": "…", "scenario": "…", "dispatch": "rule", "chosen_drivers": 20,
  "steps": [ {"drivers", "with_a_choice", "on_time", "late", "total_km", "avg_late_min", "problems"} ] }

// offline.json: driver and dispatcher without a connection, in a real browser
{ "run_at": "…", "driver": {"offline_s", "items", "gps_points", "sent_again", "lost"},
  "dispatcher": {"missed_events", "received_events"}, "checks": [ {"name", "passed", "detail"} ] }

// scale.json: one fresh run per step; the last step is the one that failed. Any lost point is a failure.
// lost_to_page = points_moved - replaced - positions that a plain WebSocket really got
{ "run_at": "…", "speed": 10, "seconds_per_step": 60, "computer": "…",
  "steps": [ {"drivers": 50, "p50_ms", "p95_ms", "max_ms", "samples",   // in a real Chrome page with the map
              "server_p95_ms",                                          // for a plain WebSocket, without a map
              "points_sent", "lost_to_server", "lost_to_page", "refused",
              "replaced",   // not lost: a newer position of the same driver came before the next send (every 0.25 s)
              "db_write_ms_p50", "db_write_ms_p95",                     // one batch: from first statement to commit
              "cpu_pct": {"backend": {"avg", "max"}, "db", "web", "simulator"}, "backend_cpu_pct",   // 100 = one core
              "simulator_own_work_ms_p95", "simulator_tick_ms_p95",     // of the 1000 ms it has per tick
              "errors", "listener_closed", "failed_because": []} ],
  "broke_at": 800 | null, "what_broke": "…" | null }
```
(Numbers above are placeholders showing the shape, not results.)
