# Fleet Dispatch Console

Delivery drivers in Chennai send their position every second. Dispatchers watch them on a live map and give them orders. AI helps: it answers questions about the live data, suggests drivers, and turns a driver's voice note into an incident.

**Demo video (4:47):** https://youtu.be/xWY4cN4ud1g

![The dispatcher page with 50 drivers in Chennai](docs/screenshots/final/1-live-map.png)

| Page | Address |
|---|---|
| Dispatcher | http://localhost:5173 |
| Driver, for example D0007 | http://localhost:5173/driver/D0007 |
| Health of the server | http://localhost:8000/health |

## Start

You need Docker (with Compose) and a browser. Ports 5173, 8000 and 5433 must be free.

```
docker compose up --build
```

This starts the database, the server, the web app and a normal shift with 50 drivers at 10x speed. Open http://localhost:5173.

- **Clear everything and start a new shift:** `docker compose restart simulator`
- **AI (optional, free):** copy `.env.example` to `.env`, add a free key from [Groq](https://console.groq.com) and/or [Google AI Studio](https://aistudio.google.com), then `docker compose up -d backend`. Without a key every AI feature still works with a simple rule, and the page says so.

## How it works

```
simulator ──WebSocket──▶ backend (FastAPI) ──▶ PostgreSQL + PostGIS
driver page ◀─WebSocket─▶    │      └──▶ Groq, then Gemini, then a simple rule
dispatcher page ◀─WebSocket──┘
```

- `/simulator` drivers on real roads from OpenStreetMap, with signal drops and bad GPS readings. The same scenario and seed always play out the same way.
- `/backend` checks and saves every message, then sends it to the pages.
- `/web` the dispatcher page and the driver page (React, MapLibre).
- [`CONTRACTS.md`](CONTRACTS.md) every table and message. [`DECISIONS.md`](DECISIONS.md) what was decided, what else was considered, and the trade-offs.

## Outside services

All are free, and none needs a card.

| Service | What for | Without it |
|---|---|---|
| [OpenFreeMap](https://openfreemap.org) | the street map | drivers, zones and orders are still shown, without streets |
| [Groq](https://console.groq.com) and [Google Gemini](https://aistudio.google.com) | copilot, suggestions, voice notes (optional, need a free key) | a simple rule answers, and the page says so |
| Speech recognition in the browser (Chrome sends the sound to Google) | speaking a note | type the note |

The roads of Chennai come from OpenStreetMap and are saved in the repository, so no road service is called.

## Try each feature

Start the stack first. The simulated clock runs 10 times faster than real time.

| Feature | Steps |
|---|---|
| Live map and zones | Open the dispatcher page. 50 drivers move. Grey lines divide the four zones. |
| Route and last 30 minutes | Click a driver on the map. Blue is the route now, the dashed line is the last 30 minutes. |
| Zone view | Click a zone name, on the map or in the table "Drivers by zone". |
| Create an order | "Create order", then "Pick on map" for the pickup and for the drop-off, "+45 min", "Create order". |
| Top 3 suggestions | They appear when an order that needs a driver is open, each with a reason. "Assign" takes one. |
| Drive yourself | Open `/driver/D0007` and press "Take over". On the dispatcher page, assign an order to D0007 (click D0007 on the map, then "Assign to D0007"). On the driver page, accept or reject within 30 real seconds, then "Picked up" and "Delivered". |
| Two dispatchers, one driver | Open the dispatcher page twice. Open two different orders, choose the same driver in both, and assign. One gets the driver, the other one sees why not. |
| Voice note to incident | On the driver page, during an order: "Report a problem", then speak (Chrome) or type "Heavy traffic near the flyover, 15 minutes late", then "Send note". On the dispatcher page the incident appears and the order gets a new time. |
| Copilot | "Copilot", then ask "Which drivers in North Zone will miss their deadline?" Ask about D0999, who does not exist, to see that it does not invent an answer. |
| Driver offline | On the driver page during an order: DevTools (F12) → Network → "Offline". The vehicle keeps driving and the page counts what is waiting. Press "Picked up". Set it back to "No throttling": everything is sent in order. |
| Dispatcher reconnect | Set a dispatcher page to "Offline", create an order in a second window, go online again. The order appears. |

Pictures of the running app are in [`docs/screenshots/final/`](docs/screenshots/final/): [order offered to a driver](docs/screenshots/final/3-order-offer.png), [two dispatchers, one driver](docs/screenshots/final/4-two-dispatchers.png), [copilot](docs/screenshots/final/5-copilot.png), [suggestions](docs/screenshots/final/6-suggestions.png), [incident](docs/screenshots/final/6-incident.png), [driver offline](docs/screenshots/final/7-driver-offline.png).

## Simulator commands

```
# Normal shift: starts by itself with docker compose up. Start it again from the beginning:
docker compose restart simulator

# The same with other numbers (Mac, Linux, Git Bash)
SIM_DRIVERS=100 SIM_SPEED=5 docker compose up -d simulator

# AI against the nearest-driver rule, the same 40 orders (Python 3.11 or newer)
python scripts/compare_ai_vs_rule.py --runs rule gemini                 # 10 drivers, with Gemini
python scripts/compare_ai_vs_rule.py --runs rule groq                   # 10 drivers, with Groq
python scripts/compare_ai_vs_rule.py --runs rule gemini --drivers 11    # the second comparison
python scripts/compare_ai_vs_rule.py --runs rule                        # without an AI key

# Scale test (Node 22 and Google Chrome). Close all driver pages first
cd web
npm ci
npm run measure:scale
```

In PowerShell, set the numbers first: `$env:SIM_DRIVERS=100; $env:SIM_SPEED=5; docker compose up -d simulator`

A run with the rule takes about half a minute. A run with Gemini took about 5 minutes, because the free plan allows 15 requests a minute. The simulated clock stands still while the AI thinks, so a slow answer never makes a delivery late. The commands write into `docs/results/`: a new run replaces the old run of the same model and keeps the others. AI answers are kept, so a second run is fast.

## Tests

The backend tests need the database: `docker compose up -d db`. They use a separate test database, never the live one.

Use PowerShell, or Git Bash. Start each block in the main folder of the repository.

```
cd backend
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt
.venv/Scripts/python -m pytest
cd ..
```

```
cd simulator
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt
.venv/Scripts/python -m pytest
cd ..
```

```
cd web
npm ci
npm test
cd ..
```

On Mac and Linux use `.venv/bin/` instead of `.venv/Scripts/`.

**20 dispatchers, one driver:** 20 different orders ask for the same driver at the same moment, exactly one gets it, 19 get "409".

```
cd backend
.venv/Scripts/python -m pytest tests/test_assignment_races.py -v
cd ..
```

In a real browser, with the stack running (from `/web`):

| Command | What it checks |
|---|---|
| `npm run measure:latency` | from the simulator sending a position to the browser having it |
| `npm run check:resilience` | the page comes back after a server and a simulator restart |
| `npm run check:offline` | driver offline and dispatcher offline: nothing lost, nothing twice |

## Measured results

Everything ran on one laptop (AMD Ryzen 7 7840HS, 16 GB). Each number comes from a file in [`docs/results/`](docs/results/).

### Update latency

**95 of 100 updates are in the browser within 267 ms.** Half of them need 125 ms or less, and the slowest needed 338 ms. The goal was 2 seconds.

Measured with 50 drivers at 10x speed for 5 minutes: 14,403 updates, from the moment the simulator sends a position to the moment the browser has it ([`latency.json`](docs/results/latency.json)). The vehicle then slides to its new place for 1.25 seconds, so it is fully there about 1.5 seconds after sending.

### How many drivers

**6,400 drivers work, 9,600 do not.** A step fails when an update needs more than 2 seconds to reach the browser, when a message is lost, or on an error.

| Drivers | Update latency p95 | Saving one second of GPS (median) | Database CPU | Server CPU | Simulator's own work (p95) | Lost |
|---|---|---|---|---|---|---|
| 50 | 0.29 s | 8 ms | 4 % | 4 % | 7 ms | 0 |
| 100 | 0.21 s | 11 ms | 5 % | 4 % | 9 ms | 0 |
| 200 | 0.21 s | 20 ms | 6 % | 4 % | 10 ms | 0 |
| 400 | 0.34 s | 37 ms | 6 % | 5 % | 18 ms | 0 |
| 800 | 0.37 s | 68 ms | 11 % | 6 % | 31 ms | 0 |
| 1,600 | 0.54 s | 153 ms | 19 % | 8 % | 48 ms | 0 |
| 3,200 | 0.62 s | 313 ms | 30 % | 13 % | 118 ms | 0 |
| 6,400 | 1.01 s | 607 ms | 64 % | 23 % | 212 ms | 0 |
| 9,600 | 10.24 s | 1024 ms | 86 % | 26 % | 316 ms | 0 |

CPU: 100 % is one full core. One minute was measured per step, with a real map open in Chrome.

- **What broke first: saving GPS to the database.** With 9,600 drivers, one second of GPS needs 1,024 ms to save. The next second is already waiting, so the queue grows and the map falls more and more behind. Nothing was lost.
- **Why:** the server saves one batch after another on one connection, and PostgreSQL uses one core for one connection. The database was at 86 % of a core on average. More cores in the laptop would not help this design.
- **It was not the simulator:** it needed 316 ms of its 1,000 ms. It was not the browser either: a plain WebSocket without a map was as late as the page.
- **What we would fix first:** split each batch by driver and save the parts on 4 connections at the same time. Then save the history separately from the live position, so the map does not wait for it.

### AI against the nearest-driver rule

The same 40 orders each time. Only the way to choose the driver differs.

| Drivers | Who chose | On time | Distance | Late orders, on average | Decisions with 2 or more free drivers | Not the nearest |
|---|---|---|---|---|---|---|
| 10 | Nearest-driver rule | 14 of 40 | 670.1 km | 14.9 min late | 14 | 0 |
| 10 | Groq `openai/gpt-oss-120b` | 14 of 40 | 670.1 km | 14.9 min late | 14 | 0 |
| 10 | Gemini `gemini-3.5-flash-lite` | 13 of 40 | 668.9 km | 14.4 min late | 14 | 1 |
| 11 | Nearest-driver rule | 19 of 40 | 645.9 km | 12.2 min late | 21 | 0 |
| 11 | Gemini `gemini-3.5-flash-lite` | 19 of 40 | 645.9 km | 12.2 min late | 21 | 1 |

**The AI does not do better than the simple rule.** For one order, the trip from pickup to drop-off takes the same time for every driver, so the nearest driver also has the most time to spare. The numbers point to the same driver for both. Often there is no choice at all, because only one driver is free. When Gemini did choose someone else, it lost one order once and changed nothing once. More in [decision 28](DECISIONS.md).

- We use 10 and 11 drivers, not 50: with 50, a free driver is always near and there is nothing to compare. The number 11 was chosen with rule runs only, before the AI was asked (decision 27).
- A Groq run with 11 drivers is in the file too, marked as **not valid**: its free daily quota ended after 27 of 40 decisions.

### Without a connection

Tested in a real browser by cutting the connection ([`offline.json`](docs/results/offline.json), 14 of 14 checks passed).

- **Driver offline for 73 seconds:** 76 updates were waiting on the device. In the whole test the device numbered 84 updates, 80 of them GPS points. 0 were lost, none came twice, and all arrived in the right order. The signal was cut a second time in the middle of sending, and the page was reloaded.
- **Dispatcher offline:** 16 order events were missed, and 16 arrived after the reconnect, each one once and in order.

## How AI tools were used

The code was written with Claude Code. Every prompt is in [`PROMPTS.md`](PROMPTS.md). The rules for the tool are in [`CLAUDE.md`](CLAUDE.md): contracts before code, no claim without a run, and a review by a second agent after each phase. Those reviews found real mistakes, for example a copilot answer "nobody will be late" that passed the check although the data said otherwise. DECISIONS.md lists them.
