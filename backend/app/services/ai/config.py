"""LLM settings from environment variables. No key for a provider means that provider is never called."""

import logging
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
# Checked in the Groq and Gemini docs on 23 Dec 2026. Override in .env when a model is retired.
DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
# Only the gpt-oss models take these. Low effort keeps answers fast and spares the small token quota.
GPT_OSS_OPTIONS = {"reasoning_effort": "low", "include_reasoning": False, "max_completion_tokens": 2048}


@dataclass(frozen=True)
class Provider:
    name: str
    url: str
    model: str
    api_key: str = field(repr=False)  # so a logged Provider never shows the key
    options: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class LLMSettings:
    providers: tuple[Provider, ...] = ()
    timeout_s: float = 8.0  # one HTTP call
    max_wait_s: float = 3.0  # longest wait before a retry; a longer Retry-After moves on to the next provider
    total_timeout_s: float = 25.0  # one completion, with every retry and the fallback provider
    cache_dir: Path | None = None  # None: the cache is lost on restart

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "LLMSettings":
        cache_dir = _value(env, "LLM_CACHE_DIR", "")
        return cls(
            providers=tuple(p for p in (PROVIDERS[name](env) for name in _provider_names(env)) if p.api_key),
            timeout_s=float(_value(env, "LLM_TIMEOUT_S", "8")),
            max_wait_s=float(_value(env, "LLM_MAX_WAIT_S", "3")),
            total_timeout_s=float(_value(env, "LLM_TOTAL_TIMEOUT_S", "25")),
            cache_dir=Path(cache_dir) if cache_dir else None,
        )


def _groq(env: Mapping[str, str]) -> Provider:
    model = _value(env, "GROQ_MODEL", DEFAULT_GROQ_MODEL)
    options = GPT_OSS_OPTIONS if model.startswith("openai/gpt-oss") else {}
    return Provider("groq", GROQ_URL, model, _value(env, "GROQ_API_KEY", ""), options)


def _gemini(env: Mapping[str, str]) -> Provider:
    model = _value(env, "GEMINI_MODEL", DEFAULT_GEMINI_MODEL)
    return Provider("gemini", GEMINI_URL, model, _value(env, "GEMINI_API_KEY", ""))


PROVIDERS: dict[str, Callable[[Mapping[str, str]], Provider]] = {"groq": _groq, "gemini": _gemini}


def _provider_names(env: Mapping[str, str]) -> list[str]:
    """Which providers may be called, first one first. With no known name in the list, all of them."""
    wanted = [name.strip().lower() for name in env.get("LLM_PROVIDERS", "").split(",") if name.strip()]
    known = list(dict.fromkeys(name for name in wanted if name in PROVIDERS)) or list(PROVIDERS)
    if not set(wanted) <= PROVIDERS.keys():
        # The unknown text is not logged: somebody could have pasted a key on the wrong line.
        log.warning("LLM_PROVIDERS has an unknown name, which is ignored. Using: %s", ", ".join(known))
    return known


def _value(env: Mapping[str, str], name: str, default: str) -> str:
    """A line like `GROQ_API_KEY=` in .env gives an empty string, which means "not set"."""
    return env.get(name, "").strip() or default
