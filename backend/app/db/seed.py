"""Seed data so a fresh `docker compose up` has zones, 50 drivers and a sim clock.

Drivers are placed at fixed (seeded) points inside the zones. The simulator replaces them
through /api/admin/reset when a run starts (CONTRACTS.md section 2).
"""

import random
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import asyncpg

SEED = 42
DRIVER_COUNT = 50
IST = timezone(timedelta(hours=5, minutes=30))
SIM_START = datetime(2026, 12, 23, 9, 0, tzinfo=IST)


@dataclass(frozen=True)
class Zone:
    id: str
    name: str
    south: float
    north: float
    west: float
    east: float


# Simple rectangles over Chennai. The simulator spreads drivers and orders over the same boxes.
ZONES = [
    Zone("Z-NORTH", "North Zone", 13.08, 13.15, 80.22, 80.30),
    Zone("Z-CENTRAL", "Central Zone", 13.03, 13.08, 80.20, 80.29),
    Zone("Z-SOUTH", "South Zone", 12.97, 13.03, 80.19, 80.27),
    Zone("Z-OMR", "OMR Zone", 12.90, 12.97, 80.22, 80.26),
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
    """Insert zones, drivers and the sim clock on an empty database. Returns True if it seeded."""
    async with conn.transaction():
        if await conn.fetchval("SELECT count(*) FROM zones") > 0:
            return False
        await conn.executemany(
            "INSERT INTO zones (id, name, polygon)"
            " VALUES ($1, $2, ST_MakeEnvelope($3, $4, $5, $6, 4326)::geography)",
            [(z.id, z.name, z.west, z.south, z.east, z.north) for z in ZONES],
        )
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
