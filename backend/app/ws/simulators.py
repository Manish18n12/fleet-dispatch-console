"""The open simulator connections: how the server tells simulated drivers about offers (CONTRACTS.md section 4.1)."""

import asyncio
import logging
from typing import Any

from fastapi import WebSocket
from starlette.websockets import WebSocketDisconnect

from app.services.assignment import ExpiredOffer

log = logging.getLogger(__name__)

SEND_TIMEOUT_S = 2.0


class Simulators:
    def __init__(self) -> None:
        self._open: set[WebSocket] = set()
        # Held from saving a controller until it is sent, so a simulator never hears an old one last.
        self.control_lock = asyncio.Lock()

    def add(self, ws: WebSocket) -> None:
        self._open.add(ws)

    def remove(self, ws: WebSocket) -> None:
        self._open.discard(ws)

    def forget_all(self) -> None:
        """After a reset: the old run must not answer offers of the new one, where order numbers start again."""
        self._open.clear()

    async def send_control(self, driver_id: str, controller: str, loc: dict[str, float] | None) -> None:
        await self._send({"type": "control", "driver_id": driver_id, "controller": controller, "loc": loc})

    async def send_offer(self, order: dict[str, Any]) -> None:
        await self._send({
            "type": "offer", "order_id": order["id"], "driver_id": order["driver_id"],
            "pickup": order["pickup"], "dropoff": order["dropoff"], "expires_at": order["offer"]["expires_at"],
        })

    async def send_offer_expired(self, offer: ExpiredOffer) -> None:
        await self._send({
            "type": "offer_closed", "order_id": offer.order_id, "driver_id": offer.driver_id, "result": "expired",
        })

    async def _send(self, message: dict[str, Any]) -> None:
        """A lost message is not a problem: an offer nobody answers ends after 30 seconds."""
        for ws in list(self._open):
            try:
                await asyncio.wait_for(ws.send_json(message), SEND_TIMEOUT_S)
            except (RuntimeError, WebSocketDisconnect, TimeoutError) as exc:
                log.info("A simulator missed a message: %r", exc)
                self.remove(ws)
