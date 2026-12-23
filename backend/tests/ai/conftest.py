"""Fixtures for the AI tests. The fakes themselves are in fakes.py, so the API tests can use them too."""

from collections.abc import Callable

import asyncpg
import httpx
import pytest

from tests.ai.fakes import FakeLLM, Fleet, json_reply, text_reply, tool_reply


@pytest.fixture
def fake() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def fleet(pool: asyncpg.Pool) -> Fleet:
    return Fleet(pool)


Replies = Callable[..., httpx.Response]


@pytest.fixture
def reply_with() -> dict[str, Replies]:
    """Test files can't import from conftest, so they get the reply builders here."""
    return {"text": text_reply, "json": json_reply, "tool": tool_reply}
