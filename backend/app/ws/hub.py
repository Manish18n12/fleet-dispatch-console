"""The live feed: keeps every open dispatcher page up to date.

Each page has its own queue and sender, so one slow page can't hold up the others.
"""

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg
from fastapi import WebSocket
from starlette.websockets import WebSocketDisconnect

from app.errors import DB_ERRORS
from app.services.views import DispatchState, read_dispatch_state, read_events_after, read_last_event_id

log = logging.getLogger(__name__)

LOCATIONS_EVERY_S = 0.25
EVENTS_EVERY_S = 0.25
PING_EVERY_S = 5.0
EVENTS_PER_READ = 500
MAX_UNSENT = 100          # groups of messages, about 20 s
TRY_AGAIN_CODE = 1013     # "try again later": the page reconnects and gets a new snapshot

Message = dict[str, Any]


class DispatchClient:
    """One open dispatcher page."""

    def __init__(self, ws: WebSocket) -> None:
        self.ws = ws
        self.refresh_lock = asyncio.Lock()  # connect and reset must not mix their snapshots
        self._unsent: asyncio.Queue[list[str]] = asyncio.Queue()
        self._held: list[Message] | None = []  # None = live; a list = messages wait for the snapshot
        self._last_event_id = 0  # events up to here are already in the page's snapshot
        self.must_close = asyncio.Event()

    def hold(self) -> None:
        """Keep live messages back until the next snapshot is queued."""
        if self._held is None:
            self._held = []

    def push(self, messages: list[Message], texts: list[str]) -> None:
        """Queue one group. `texts` is the same group as JSON, made once for all pages."""
        if self.must_close.is_set():
            return  # after a gap nothing more may follow, or the page would think it has everything
        if self._held is not None:
            self._held += messages
        elif self._unsent.qsize() >= MAX_UNSENT:
            self.must_close.set()
        else:
            self._unsent.put_nowait([t for m, t in zip(messages, texts, strict=True) if not self._already_has(m)])

    def send_state(self, state: DispatchState) -> None:
        """Queue hello, missed events and snapshot as one unit, then what was held back meanwhile."""
        self._last_event_id = state.snapshot["last_event_id"]
        newer = [m for m in self._held or [] if not self._already_has(m)]
        self._held = None
        self._unsent.put_nowait([json.dumps(m) for m in [state.hello, *state.missed_events, state.snapshot, *newer]])

    def _already_has(self, message: Message) -> bool:
        return message["type"] == "event" and message["event_id"] <= self._last_event_id

    async def run_sender(self) -> None:
        while True:
            for text in await self._unsent.get():
                await self.ws.send_text(text)


class DispatchHub:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool
        self._clients: set[DispatchClient] = set()
        self._changed: dict[str, Message] = {}  # newest position per driver since the last send
        self._last_event_id = 0
        self._tasks: list[asyncio.Task[None]] = []

    async def start(self) -> None:
        async with self._pool.acquire() as conn:
            self._last_event_id = await read_last_event_id(conn)
        self._tasks = [
            asyncio.create_task(_repeat(LOCATIONS_EVERY_S, self.send_locations)),
            asyncio.create_task(_repeat(EVENTS_EVERY_S, self.send_new_events)),
            asyncio.create_task(_repeat(PING_EVERY_S, self.send_ping)),
        ]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

    # --- pages ------------------------------------------------------------------------------

    async def serve(self, ws: WebSocket, last_event_id: int | None) -> None:
        """Run one page's connection until either side closes it (CONTRACTS.md section 4.2)."""
        client = DispatchClient(ws)
        self._clients.add(client)  # subscribed before reading the state, so nothing falls in between
        jobs = [asyncio.create_task(job) for job in (client.run_sender(), _wait_for_close(ws), client.must_close.wait())]
        try:
            await self._refresh(client, last_event_id)
            await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
        except DB_ERRORS as exc:
            log.warning("Could not read the state for a dispatcher page: %r", exc)
        finally:
            self._clients.discard(client)
            await _stop_jobs(jobs)
        await _close_quietly(ws, TRY_AGAIN_CODE)

    async def refresh_all(self) -> None:
        """After a reset: every open page gets a new hello and snapshot."""
        self._changed.clear()  # positions from before the reset
        clients = list(self._clients)
        results = await asyncio.gather(*(self._refresh(client, None) for client in clients), return_exceptions=True)
        for client, error in zip(clients, results, strict=True):
            if isinstance(error, Exception):
                log.warning("Could not refresh a dispatcher page, so it must reconnect: %r", error)
                client.must_close.set()

    async def _refresh(self, client: DispatchClient, last_event_id: int | None) -> None:
        async with client.refresh_lock:
            client.hold()
            client.send_state(await read_dispatch_state(self._pool, last_event_id))

    # --- live messages ----------------------------------------------------------------------

    def broadcast(self, messages: list[Message]) -> None:
        """Send a group to every page. A group counts once, so a burst of events can't make a page look slow."""
        texts = [json.dumps(message) for message in messages]
        for client in self._clients:
            client.push(messages, texts)

    def driver_moved(self, locations: list[Message]) -> None:
        """Remember only the newest position per driver; it goes out with the next group."""
        self._changed.update((location["id"], location) for location in locations)

    async def send_locations(self) -> None:
        if not self._changed:
            return
        changed, self._changed = self._changed, {}
        self.broadcast([{"type": "locations", "server_sent_at": _now_ms(), "drivers": list(changed.values())}])

    async def send_new_events(self) -> None:
        """Read events from the table instead of from memory: always committed, always in order."""
        async with self._pool.acquire() as conn:
            events = await read_events_after(conn, self._last_event_id, EVENTS_PER_READ)
        if events:
            self.broadcast(events)
            self._last_event_id = events[-1]["event_id"]

    async def send_ping(self) -> None:
        self.broadcast([{"type": "ping"}])


async def _repeat(every_s: float, job: Callable[[], Awaitable[None]]) -> None:
    """Run job again and again. One failure is logged and must never stop the live feed."""
    while True:
        await asyncio.sleep(every_s)
        try:
            await job()
        except Exception:
            log.exception("Live feed job %s failed; trying again", getattr(job, "__name__", job))


async def _stop_jobs(jobs: list[asyncio.Task[Any]]) -> None:
    for job in jobs:
        job.cancel()
    await asyncio.wait(jobs)
    for job in jobs:
        if not job.cancelled() and (error := job.exception()):
            log.info("A dispatcher page connection ended: %r", error)


async def _wait_for_close(ws: WebSocket) -> None:
    """Dispatcher pages don't send anything; reading is how we notice that they left."""
    while (await ws.receive())["type"] != "websocket.disconnect":
        pass


async def _close_quietly(ws: WebSocket, code: int) -> None:
    try:
        await ws.close(code=code)
    except (RuntimeError, WebSocketDisconnect):
        pass  # already closed by the other side


def _now_ms() -> int:
    return int(time.time() * 1000)
