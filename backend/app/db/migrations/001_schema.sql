-- Schema from CONTRACTS.md section 1. Change CONTRACTS.md first, then add a new migration file.

CREATE EXTENSION IF NOT EXISTS postgis;

-- One row. The latest simulated time the simulator reported.
CREATE TABLE sim_clock (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  sim_now     timestamptz NOT NULL,
  speed       real        NOT NULL DEFAULT 1,
  paused      boolean     NOT NULL DEFAULT false,
  scenario    text,
  seed        integer,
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
  sim_ts             timestamptz NOT NULL
);

-- Every order/incident event, for live push and for replay after a dispatcher reconnects.
CREATE TABLE events (
  event_id   bigserial PRIMARY KEY,
  type       text NOT NULL,                                -- see §5
  payload    jsonb NOT NULL,
  sim_ts     timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
