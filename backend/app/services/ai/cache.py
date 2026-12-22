"""Saves good LLM replies, so the same question costs no quota and gives the same result."""

import hashlib
import json
import logging
import os
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

MAX_IN_MEMORY = 1000


def cache_key(request: dict[str, Any]) -> str:
    """Hash of everything that changes the answer: model, messages, tools and answer format."""
    text = json.dumps(request, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


class ReplyCache:
    """One small JSON file per reply when a folder is given (survives a restart), else memory only."""

    def __init__(self, folder: Path | None) -> None:
        self._folder = folder
        self._memory: OrderedDict[str, dict[str, Any]] = OrderedDict()

    def get(self, key: str) -> dict[str, Any] | None:
        if self._folder is None:
            return self._memory.get(key)
        try:
            message = json.loads(self._path(key).read_text(encoding="utf-8"))
        except (OSError, ValueError):  # not there, or half-written: ask the LLM again
            return None
        return message if isinstance(message, dict) else None

    def put(self, key: str, message: dict[str, Any]) -> None:
        if self._folder is None:
            self._memory[key] = message
            if len(self._memory) > MAX_IN_MEMORY:
                self._memory.popitem(last=False)
            return
        try:
            self._folder.mkdir(parents=True, exist_ok=True)
            # Write beside the target, then rename: a reader never sees half a file.
            draft = self._folder / f"{key}.{uuid.uuid4().hex}.tmp"
            draft.write_text(json.dumps(message), encoding="utf-8")
            os.replace(draft, self._path(key))
        except OSError as exc:
            log.warning("Could not save an LLM reply in the cache: %s", exc)

    def forget(self, key: str) -> None:
        self._memory.pop(key, None)
        if self._folder is not None:
            try:
                self._path(key).unlink(missing_ok=True)
            except OSError as exc:
                log.warning("Could not remove an LLM reply from the cache: %s", exc)

    def _path(self, key: str) -> Path:
        return self._folder / f"{key}.json"
