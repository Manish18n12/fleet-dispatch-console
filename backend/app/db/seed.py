"""Seed data so a fresh `docker compose up` has zones, 50 drivers and a sim clock.

Drivers are placed at fixed (seeded) points inside the zones. The simulator replaces them
through /api/admin/reset when a run starts (CONTRACTS.md section 2).
"""

import random
from dataclasses import dataclass
from datetime import datetime

import asyncpg

from app.timeutil import IST

SEED = 42
DRIVER_COUNT = 50
SIM_START = datetime(2026, 12, 23, 9, 0, tzinfo=IST)


@dataclass(frozen=True)
class Zone:
    id: str
    name: str
    south: float
    north: float
    west: float
    east: float


# Four strips across the whole road graph, plus about 500 m around it for GPS error. They share their full borders,
# so there is no gap and no overlap. The simulator has the same list (simulator/sim/scenario.py).
ZONES = [
    Zone("Z-NORTH", "North Zone", 13.08, 13.155, 80.185, 80.305),
    Zone("Z-CENTRAL", "Central Zone", 13.03, 13.08, 80.185, 80.305),
    Zone("Z-SOUTH", "South Zone", 12.97, 13.03, 80.185, 80.305),
    Zone("Z-OMR", "OMR Zone", 12.895, 12.97, 80.185, 80.305),
]

FIRST_NAMES = [
    "Arun", "Bala", "Chitra", "Divya", "Ezhil", "Farhan", "Gokul", "Hari", "Indira", "Jaya",
    "Karthik", "Lakshmi", "Mani", "Nandhini", "Prakash", "Revathi", "Senthil", "Tamil", "Uma", "Vijay",
]
INITIALS = "ABCDEGKMNPRSTV"


def driver_rows(count: int = DRIVER_COUNT, seed: int = SEED) -> list[tuple[str, str, float, float]]:
    """(id, name, lat, lng) for each seed driver. Same seed gives the same list."""
    rng = random.Random(seed)
    rows = []
    for n in range(1, count + 1):
        zone = ZONES[(n - 1) % len(ZONES)]
        lat = rng.uniform(zone.south, zone.north)
        lng = rng.uniform(zone.west, zone.east)
        name = f"{rng.choice(FIRST_NAMES)} {rng.choice(INITIALS)}"
        rows.append((f"D{n:04d}", name, lat, lng))
    return rows


async def seed_if_empty(conn: asyncpg.Connection) -> bool:
    """Insert drivers and the sim clock on an empty database. Returns True if it seeded.

    Zones are written on every start, so a changed zone also reaches a database that already exists.
    """
    async with conn.transaction():
        await conn.executemany(
            "INSERT INTO zones (id, name, polygon)"
            " VALUES ($1, $2, ST_MakeEnvelope($3, $4, $5, $6, 4326)::geography)"
            " ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, polygon = EXCLUDED.polygon",
            [(z.id, z.name, z.west, z.south, z.east, z.north) for z in ZONES],
        )
        if await conn.fetchval("SELECT EXISTS (SELECT 1 FROM sim_clock)"):
            return False
        await conn.executemany(
            "INSERT INTO drivers (id, name, last_loc, last_sim_ts)"
            " VALUES ($1, $2, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, $5)",
            [(*row, SIM_START) for row in driver_rows()],
        )
        await conn.execute(
            "INSERT INTO sim_clock (id, sim_now, speed, scenario, seed) VALUES (1, $1, 1, 'seed', $2)",
            SIM_START,
            SEED,
        )
    return True
