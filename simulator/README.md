# Driver simulator

Simulated delivery drivers on the real Chennai road graph. It talks to the backend exactly as in
`CONTRACTS.md` §2, §4.1 and §6: `POST /api/admin/reset` first, then `/ws/ingest` (a `clock` and a
`gps_batch` every real second, `route` when a driver starts a path), plus REST calls for orders.

## Commands

Run from the `simulator/` folder (the backend must be up, default `http://localhost:8000`).

```bash
# Normal shift: 50 drivers wandering, 36 orders over 2 sim hours, 10x speed, humans dispatch.
python -m sim --scenario scenarios/normal_shift.json

# AI vs rule comparison: 10 parked drivers, 40 orders, clock paused while the backend answers.
python -m sim --scenario scenarios/compare_40_orders.json --dispatch rule
python -m sim --scenario scenarios/compare_40_orders.json --dispatch ai

# Scale test: wandering drivers, no orders. Raise --drivers until something breaks.
python -m sim --scenario scenarios/scale_test.json --drivers 400
```

Flags override the file: `--drivers N  --speed X  --seed S  --dispatch none|rule|ai  --duration-min M
--backend URL` (env `BACKEND_URL` also works). `--summary-file out.json` writes what was delivered
and the total road km at the end (for the comparison report).

**Dry run (no backend, no network):** add `--dry-run` and every message the simulator would send is
printed as one JSON line (`--out file.jsonl` writes it to a file). A tiny pretend backend answers
just enough to keep going. The same file and seed give the same output byte for byte.

```bash
python -m sim --scenario scenarios/compare_40_orders.json --dry-run --out run.jsonl
```

If the backend is not reachable the simulator prints a clear message and retries every 3 s.

**With docker compose:** `docker compose up` already runs a normal shift. Only one simulator can run at a time:
starting another one resets the data, and the older one stops by itself. To get the normal shift back:
`docker compose restart simulator`.

## Setup and tests

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt     # Windows; use .venv/bin/python elsewhere
.venv/Scripts/python -m pytest -q                                # needs no backend
```

Rebuild the road graph (needs internet, `requirements-build.txt`; the result is committed):
`python scripts/build_graph.py`. Regenerate the scenario files: `python scripts/make_scenarios.py`
(do not do this after looking at a comparison result: the orders must stay fixed).

Docker: `docker build -t sim simulator` then `docker run --rm sim --scenario scenarios/normal_shift.json --backend http://host.docker.internal:8000`.

## How it works

- **Determinism.** One seed. Driver starts and names come from `Random(f"{seed}:setup")`; each driver
  has its own `Random(f"{seed}:driver:{id}")` for destinations, noise and accept delays.
- **Time.** Tick `k` has `sim_ts = start + k * speed` seconds and is sent once per real second. In
  `--dry-run` there is no waiting, so a shift finishes in a couple of seconds. `sent_at` is the real
  time the batch is written to the socket (a fixed fake value in dry run).
- **Pause.** With `lockstep: true` each tick sends `clock` with `paused: true`, makes every backend
  call and waits for each reply, then sends `paused: false` and the GPS batch. `Simulation.pause()`
  does the same hold for any other reason.
- **Roads.** `data/chennai_graph.graphml`: drivable main roads (motorway, trunk, primary, secondary,
  tertiary, their links, and `unclassified`) in the box N 13.15, S 12.90, E 80.30, W 80.19, largest
  strongly connected part. Shortest path by edge `length`. Speed by road class: motorway/trunk 40,
  primary 35, secondary 30, tertiary 25, links 25, other 20 km/h.
- **Noise.** `drop_rate`: the driver is left out of that batch. `bad_reading_rate`: the point is moved
  20-80 m (`bad_reading_m`) in a random direction with `accuracy_m` 30-100. Normal points: 3-10.
- **Orders.** `at_min` and `deadline_min` are minutes after the scenario `start`; the order is created
  with `POST /api/orders` at the first tick on or after `at_min`, with `scenario_ref`. Pickups and
  dropoffs are snapped to graph nodes.
- **Offers.** On `offer` (or the assign reply) a driver accepts after `accept_delay_s` sim seconds, or
  rejects with probability `reject_rate`. Then: drive to pickup, `/pickup`, drive to dropoff, `/deliver`
  with `distance_m` = sum of the road-route lengths of both legs (the same lengths the backend gets).
- **Dispatch** `rule` or `ai` (CONTRACTS.md §6.1): each tick, oldest waiting order first, `/suggestions`
  with that mode, assign rank 1. Nothing suggested: it waits for the next tick.
- **Human takeover.** `control: human` stops GPS for that driver and drops the simulator's own offer or
  job (the tab owns them now). `control: sim` puts the driver on the road at the given `loc` and it
  carries on as an idle driver.
- **Ends** at `duration_min`, or earlier when every scenario order is finished and the
  simulator dispatches (`rule` or `ai`). With `dispatch: none` people are working, so the shift goes on.

## Scenario file extras

`drivers` may be `{"count": N, "start": "random_on_graph"}` (spread over the four zones in turn) or a
list of `{id, lat, lng}` (also accepted as the value of `start`). Zone rectangles used for spreading:
Z-NORTH lat 13.08-13.155; Z-CENTRAL 13.03-13.08; Z-SOUTH 12.97-13.03; Z-OMR 12.895-12.97; all lng 80.185-80.305.
Together they cover every road in the graph.
