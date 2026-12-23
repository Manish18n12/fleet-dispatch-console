"""One LLM client for every AI feature: cache first, then Groq, then Gemini, always within a time limit."""

import asyncio
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from app.services.ai.cache import ReplyCache, cache_key
from app.services.ai.config import LLMSettings, Provider
from app.services.ai.wire import LLMReply, build_body, parse_message

log = logging.getLogger(__name__)

RETRIES = 1  # per provider; the other provider is a better bet than a third try
DEFAULT_WAIT_S = 1.0
RETRY_IN_TEXT = re.compile(r"retry in (\d{1,6}(?:\.\d+)?)s\b")
REST_S = 15.0  # a provider that just failed is skipped this long, so the next request does not wait for it too


class LLMUnavailable(Exception):
    """No provider gave a usable reply. The caller uses its rule fallback."""


class ProviderError(Exception):
    def __init__(self, reason: str, can_retry: bool, retry_after_s: float | None = None) -> None:
        super().__init__(reason)
        self.can_retry = can_retry
        self.wait_s = DEFAULT_WAIT_S if retry_after_s is None else retry_after_s


class LLMClient:
    """Create one per app and close it on shutdown. `http`, `sleep` and `clock` are replaced in tests."""

    def __init__(
        self,
        settings: LLMSettings,
        http: httpx.AsyncClient | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._settings = settings
        self._http = http or httpx.AsyncClient()
        self._sleep = sleep
        self._clock = clock
        self._cache = ReplyCache(settings.cache_dir)
        self._resting_until: dict[str, float] = {}

    async def aclose(self) -> None:
        await self._http.aclose()

    async def complete(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str = "auto",
        json_schema: dict[str, Any] | None = None,
    ) -> LLMReply:
        """Raises LLMUnavailable when there is no key or no provider answers in time."""
        bodies = [(p, build_body(p, messages, tools, tool_choice, json_schema)) for p in self._settings.providers]
        # Look at every provider's cache before any network call: a rerun then repeats a Gemini answer too.
        for provider, body in bodies:
            key = cache_key(body)
            if message := self._cache.get(key):
                return LLMReply(message, provider.name, provider.model, key, from_cache=True)
        try:
            async with asyncio.timeout(self._settings.total_timeout_s):
                return await self._ask_providers(bodies)
        except TimeoutError as exc:
            raise LLMUnavailable("the LLM took too long") from exc

    def forget(self, reply: LLMReply) -> None:
        """Drop a reply the caller found to be wrong, so it is not repeated from the cache."""
        self._cache.forget(reply.cache_key)

    async def _ask_providers(self, bodies: list[tuple[Provider, dict[str, Any]]]) -> LLMReply:
        for provider, body in sorted(bodies, key=lambda item: self._rest_left(item[0]) > 0):
            rest = self._rest_left(provider)
            if rest > self._settings.max_wait_s:
                continue
            if rest > 0:
                await self._sleep(rest)
            if message := await self._ask(provider, body):
                key = cache_key(body)
                self._cache.put(key, message)
                return LLMReply(message, provider.name, provider.model, key)
        raise LLMUnavailable("no LLM provider gave a usable reply")

    async def _ask(self, provider: Provider, body: dict[str, Any]) -> dict[str, Any] | None:
        """One provider with its retries. None means: try the next provider."""
        for attempt in range(RETRIES + 1):
            try:
                return await self._post(provider, body)
            except ProviderError as err:
                log.warning("LLM call to %s (%s) failed: %s", provider.name, provider.model, err)
                if not err.can_retry:
                    break
                if attempt == RETRIES or err.wait_s > self._settings.max_wait_s:
                    self._resting_until[provider.name] = self._clock() + max(err.wait_s, REST_S)
                    break
                await self._sleep(err.wait_s)
        return None

    async def _post(self, provider: Provider, body: dict[str, Any]) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {provider.api_key}"}
        try:
            # httpx's own timeout restarts with every byte received; this one covers the whole call.
            async with asyncio.timeout(self._settings.timeout_s):
                response = await self._http.post(provider.url, json=body, headers=headers, timeout=None)
        except TimeoutError as exc:
            raise ProviderError("timeout", can_retry=True) from exc
        except (httpx.HTTPError, UnicodeError) as exc:
            # Only the type: the text of a bad-header error contains the key.
            raise ProviderError(type(exc).__name__, can_retry=True) from None
        if response.status_code == 429 or response.status_code >= 500:
            raise ProviderError(f"HTTP {response.status_code}", True, _retry_after_s(response))
        if response.status_code != 200:
            raise ProviderError(f"HTTP {response.status_code}{_bad_request_detail(response)}", can_retry=False)
        try:
            return parse_message(response.json())
        except ValueError as exc:
            raise ProviderError(f"bad reply: {exc}", can_retry=False) from exc

    def _rest_left(self, provider: Provider) -> float:
        return max(0.0, self._resting_until.get(provider.name, 0.0) - self._clock())


def _retry_after_s(response: httpx.Response) -> float | None:
    """Groq says it in a header, Gemini only in the text: "Please retry in 52.1s"."""
    in_text = RETRY_IN_TEXT.search(response.text)
    try:
        seconds = float(response.headers.get("retry-after") or (in_text[1] if in_text else ""))
    except ValueError:
        return None
    return seconds if math.isfinite(seconds) and seconds >= 0 else None


def _bad_request_detail(response: httpx.Response) -> str:
    """The provider's own explanation, for 400 only: a 401 text can repeat part of the key."""
    if response.status_code != 400:
        return ""
    try:
        return f": {str(response.json()['error']['message'])[:200]}"
    except (ValueError, KeyError, TypeError):
        return ""
