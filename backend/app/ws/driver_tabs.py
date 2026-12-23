"""The open driver pages: who is in charge of which driver, and what each page must hear (CONTRACTS.md section 4.3)."""

import asyncio
import json
import logging
from dataclasses import dataclass
from typing import Any

import asyncpg
from fastapi import WebSocket

from app.errors import DB_ERRORS
from app.services.views import offer_json, read_driver_state

log = logging.getLogger(__name__)

REPLACED_CODE = 4001
UNKNOWN_DRIVER_CODE = 4404
TRY_AGAIN_CODE = 1013  # the tab reconnects and sends everything that has no ack again
REPLACED = {"type": "replaced", "message": "This driver was taken over in another tab."}

Message = dict[str, Any]


@dataclass(frozen=True)
class Close:
    code: int


class DriverTab:
    """One open page. Messages go through a queue, so a phone with a bad connection can't hold up anybody else.

    The queue can't grow without end: the web server drops a connection that stops answering its pings.
    """

    def __init__(self, ws: WebSocket, driver_id: str) -> None:
        self.ws = ws
        self.driver_id = driver_id
        self.tab_id: str | None = None  # known after `takeover`
        self.hello_lock = asyncio.Lock()
        self._unsent: asyncio.Queue[Message | Close] = asyncio.Queue()
        self._held: list[Message] | None = None  # a list while a hello is being read

    def send(self, message: Message) -> None:
        if self._held is None:
            self._unsent.put_nowait(message)
        else:
            self._held.append(message)

    def close(self, code: int) -> None:
        """Close after everything queued before it was sent."""
        self._unsent.put_nowait(Close(code))

    def hold(self) -> None:
        self._held = []

    def send_after_hold(self, hello: Message | None) -> None:
        """The hello first, then what came in while it was read: an older hello must not undo a newer offer."""
        held, self._held = self._held or [], None
        for message in [hello, *held] if hello else held:
            self._unsent.put_nowait(message)

    async def run_sender(self) -> None:
        while not isinstance(item := await self._unsent.get(), Close):
            await self.ws.send_text(json.dumps(item))
        await self.ws.close(code=item.code)


class DriverTabs:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self._pool = pool
        self._open: dict[str, set[DriverTab]] = {}
        # In charge of a driver. It stays here while its connection is lost, so another tab can see that.
        self._active: dict[str, DriverTab] = {}
        # Who is in charge is kept here and in the database. The lock keeps the two the same.
        self._locks: dict[str, asyncio.Lock] = {}

    def add(self, tab: DriverTab) -> None:
        self._open.setdefault(tab.driver_id, set()).add(tab)

    def remove(self, tab: DriverTab) -> None:
        tabs = self._open.get(tab.driver_id, set())
        tabs.discard(tab)
        if not tabs:
            self._open.pop(tab.driver_id, None)

    # --- who is in charge ---------------------------------------------------------------------

    def lock(self, driver_id: str) -> asyncio.Lock:
        """Held for a takeover, a release and every queued item of this driver."""
        return self._locks.setdefault(driver_id, asyncio.Lock())

    def is_active(self, tab: DriverTab) -> bool:
        return self._active.get(tab.driver_id) is tab

    def activate(self, tab: DriverTab, tab_id: str) -> None:
        """Put this tab in charge and send the old one away."""
        old = self._active.get(tab.driver_id)
        tab.tab_id = tab_id
        self._active[tab.driver_id] = tab
        if old is None or old is tab:
            return
        if old.tab_id != tab_id:  # the same page on a new connection must not hear that it was replaced
            old.send(REPLACED)
        old.close(REPLACED_CODE)

    def deactivate(self, tab: DriverTab) -> None:
        self._active.pop(tab.driver_id, None)

    # --- messages -----------------------------------------------------------------------------

    async def send_hello(self, tab: DriverTab) -> bool:
        """False when the driver does not exist (any more)."""
        async with tab.hello_lock:
            tab.hold()
            state = None
            try:
                state = await read_driver_state(self._pool, tab.driver_id)
            finally:
                active = self._active.get(tab.driver_id)
                tab.send_after_hold(state and {"type": "hello", **state, "active_tab": active and active.tab_id})
        return state is not None

    async def start_new_run(self) -> None:
        """After a reset nobody is in charge, and every open page starts again from a new hello."""
        self._active.clear()
        for tab in [tab for tabs in self._open.values() for tab in tabs]:
            try:
                if not await self.send_hello(tab):
                    tab.close(UNKNOWN_DRIVER_CODE)
            except DB_ERRORS as exc:
                log.warning("Could not tell driver page %s about the reset, so it must reconnect: %r", tab.driver_id, exc)
                tab.close(TRY_AGAIN_CODE)

    def send(self, driver_id: str, message: Message) -> None:
        for tab in self._open.get(driver_id, ()):
            tab.send(message)

    def broadcast(self, message: Message) -> None:
        for driver_id in self._open:
            self.send(driver_id, message)

    def send_offer(self, order: Message) -> None:
        self.send(order["driver_id"], {"type": "offer", **offer_json(order)})

    def send_offer_expired(self, driver_id: str, order_id: str) -> None:
        self.send(driver_id, {"type": "offer_closed", "order_id": order_id, "result": "expired"})

    def send_order(self, driver_id: str, order: Message) -> None:
        self.send(driver_id, {"type": "order", "order": order})
