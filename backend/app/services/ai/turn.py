"""One copilot turn: runs tools and remembers what they returned, so the answer can be checked against it."""

from dataclasses import dataclass, field
from typing import Any

import asyncpg

from app.services.ai.facts import Facts
from app.services.ai.tools import run_tool
from app.services.clock import read_clock


@dataclass
class Turn:
    pool: asyncpg.Pool
    facts: Facts
    sim_now: str | None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)  # only calls that really ran

    async def run(self, name: str, arguments: str) -> Any:
        # A connection per tool, not per turn: the LLM can take seconds and the pool is small.
        async with self.pool.acquire() as conn:
            result = await run_tool(conn, name, arguments)
        if result.args is not None:
            self.tool_calls.append({"name": name, "args": result.args})
            self.facts.add(result.data)
        return result.data


async def start_turn(pool: asyncpg.Pool) -> Turn:
    async with pool.acquire() as conn:
        zones = {row["id"]: row["name"] for row in await conn.fetch("SELECT id, name FROM zones ORDER BY id")}
        clock = await read_clock(conn)
    return Turn(pool, Facts(zones, clock["sim_now"]), clock["sim_now"])
