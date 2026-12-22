"""Fake LLM providers and small database builders. No test here talks to a real LLM."""

import json
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import asyncpg
import httpx
import pytest

from app.db.seed import SIM_START
from app.services.ai.client import LLMClient
from app.services.ai.config import LLMSettings

KEYS = {"GROQ_API_KEY": "fake-groq-key", "GEMINI_API_KEY": "fake-gemini-key"}


def text_reply(text: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": text}}]})


def json_reply(data: Any) -> httpx.Response:
    return text_reply(json.dumps(data))


def tool_reply(name: str, **args: Any) -> httpx.Response:
    call = {"id": f"call_{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
    message = {"content": None, "reasoning": "not needed", "tool_calls": [call]}
    return httpx.Response(200, json={"choices": [{"finish_reason": "tool_calls", "message": message}]})


class FakeLLM:
    """Answers each HTTP call with the next scripted reply and records what was sent."""

    def __init__(self) -> None:
        self.replies: list[httpx.Response | Exception] = []
        self.requests: list[httpx.Request] = []
        self.sleeps: list[float] = []
        self.now = 1000.0

    def script(self, *replies: httpx.Response | Exception) -> None:
        self.replies += replies

    def client(self, env: dict[str, str] | None = None) -> LLMClient:
        http = httpx.AsyncClient(transport=httpx.MockTransport(self._answer))
        settings = LLMSettings.from_env(KEYS if env is None else env)
        return LLMClient(settings, http=http, sleep=self._sleep, clock=lambda: self.now)

    def hosts(self) -> list[str]:
        return ["groq" if "groq" in r.url.host else "gemini" for r in self.requests]

    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert self.replies, "the code made an LLM call the test did not expect"
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    async def _sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def fake() -> FakeLLM:
    return FakeLLM()


class Fleet:
    """Puts drivers, orders and incidents in the test database."""

    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def driver(self, driver_id: str, lat: float, lng: float, status: str = "free", seen_s_ago: int = 0) -> None:
        await self.pool.execute(
            "UPDATE drivers SET last_loc = ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, status = $4,"
            " last_seen = now() - make_interval(secs => $5) WHERE id = $1",
            driver_id, lat, lng, status, seen_s_ago,
        )

    async def order(
        self,
        status: str = "created",
        driver_id: str | None = None,
        zone_id: str = "Z-NORTH",
        pickup: tuple[float, float] = (13.10, 80.25),
        dropoff: tuple[float, float] = (13.12, 80.26),
        deadline_min: int = 60,
        eta_min: int | None = None,
    ) -> str:
        eta = None if eta_min is None else SIM_START + timedelta(minutes=eta_min)
        return await self.pool.fetchval(
            "INSERT INTO orders (pickup, dropoff, zone_id, created_sim, deadline, status, driver_id, eta) VALUES"
            " (ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography,"
            " $5, $6, $7, $8, $9, $10) RETURNING id",
            *pickup, *dropoff, zone_id, SIM_START, SIM_START + timedelta(minutes=deadline_min), status, driver_id, eta,
        )

    async def incident(self, driver_id: str, lat: float, lng: float, text: str = "jam", minutes: float = 15) -> str:
        return await self.pool.fetchval(
            "INSERT INTO incidents (driver_id, type, location_text, loc, expected_delay_min, raw_text, source, sim_ts)"
            " VALUES ($1, 'traffic', $4, ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $5, $4, 'llm', $6)"
            " RETURNING id",
            driver_id, lat, lng, text, minutes, SIM_START,
        )


@pytest.fixture
def fleet(pool: asyncpg.Pool) -> Fleet:
    return Fleet(pool)


Replies = Callable[..., httpx.Response]


@pytest.fixture
def reply_with() -> dict[str, Replies]:
    """Test files can't import from conftest, so they get the reply builders here."""
    return {"text": text_reply, "json": json_reply, "tool": tool_reply}
