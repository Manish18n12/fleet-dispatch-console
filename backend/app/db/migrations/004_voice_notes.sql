-- A note is saved here first, so the AI can take its time and a restart loses nothing (CONTRACTS.md section 2.4).
CREATE TABLE voice_notes (
  id          bigserial PRIMARY KEY,
  driver_id   text NOT NULL REFERENCES drivers(id),
  text        text NOT NULL,
  loc         geography(Point, 4326) NOT NULL,
  sim_ts      timestamptz NOT NULL,
  incident_id text REFERENCES incidents(id)
);
