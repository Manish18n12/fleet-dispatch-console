"""Talking to the real backend: REST calls and the /ws/ingest socket (CONTRACTS.md §2, §4.1)."""
import asyncio
import json
import sys
import time
from datetime import datetime
from typing import Any, Protocol

import httpx
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, WebSocketException

RETRY_S = 3.0
REPLACED_RUN_CODE = 4002  # close code: another run was started after ours (CONTRACTS.md §0, "Runs")
REST_TIMEOUT_S = 15.0
CLOCK_WAIT_S = 10.0
SUGGESTIONS_TIMEOUT_S = 200.0  # in the comparison the backend may wait for the free AI quota


class BackendError(Exception):
    """The backend answered with an error (for example 409 driver_not_free)."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code


class BackendUnavailable(Exception):
    """The backend could not be reached at all."""


class RunReplaced(Exception):
    """Another simulator run was started; this one must stop, or both would move the same drivers."""


class Backend(Protocol):
    """What the engine needs. HttpBackend is the real one, DryRunBackend a stand-in with no network."""

    def set_tick(self, tick: int) -> None: ...
    async def start(self, reset_body: dict) -> None: ...
    async def stop(self) -> None: ...
    async def send_ws(self, message: dict) -> None: ...
    def poll_messages(self) -> list[dict]: ...
    async def wait_for_clock(self, sim_now: str) -> None: ...
    async def create_order(self, body: dict) -> dict: ...
    async def suggestions(self, order_id: str, mode: str) -> dict: ...
    async def assign(self, order_id: str, driver_id: str, source: str) -> dict: ...
    async def order_action(self, order_id: str, action: str, body: dict) -> dict: ...
    async def get_driver(self, driver_id: str) -> dict: ...


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


class HttpBackend:
    def __init__(self, base_url: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self._http = httpx.AsyncClient(base_url=self.base_url, timeout=REST_TIMEOUT_S, transport=transport)
        self._inbox: list[dict] = []
        self._ws: Any = None
        self._ws_task: asyncio.Task | None = None
        self._ws_warned = False
        self._run_id = ""
        self._replaced = False

    def set_tick(self, tick: int) -> None:
        """Only the dry run labels lines with the tick."""

    # --- startup ----------------------------------------------------------------------------

    async def start(self, reset_body: dict) -> None:
        await self._reset_with_retry(reset_body)
        self._ws_task = asyncio.create_task(self._ws_loop())
        for _ in range(int(10 / 0.1)):
            if self._ws is not None:
                return
            await asyncio.sleep(0.1)
        log("Warning: /ws/ingest is not open yet; GPS will start flowing when it connects.")

    async def stop(self) -> None:
        if self._ws_task:
            self._ws_task.cancel()
        if self._ws is not None:
            await self._ws.close()
        await self._http.aclose()

    async def _reset_with_retry(self, body: dict) -> None:
        while True:
            try:
                self._run_id = (await self._request("POST", "/api/admin/reset", body))["run_id"]
                return
            except BackendUnavailable as exc:
                log(f"Backend not reachable at {self.base_url} ({exc}). Is it running? Retrying in {RETRY_S:.0f} s.")
            except BackendError as exc:
                if exc.status < 500:
                    raise
                log(f"Backend error during reset ({exc}). Retrying in {RETRY_S:.0f} s.")
            await asyncio.sleep(RETRY_S)

    # --- websocket --------------------------------------------------------------------------

    def _ws_url(self) -> str:
        return self.base_url.replace("https://", "wss://", 1).replace("http://", "ws://", 1) + f"/ws/ingest?run_id={self._run_id}"

    async def _ws_loop(self) -> None:
        """Keep the socket open; read server messages into the inbox."""
        while True:
            try:
                async with connect(self._ws_url(), proxy=None) as ws:
                    self._ws, self._ws_warned = ws, False
                    log("Connected to /ws/ingest")
                    async for raw in ws:
                        self._inbox.append(json.loads(raw))
            except ConnectionClosed as exc:
                self._replaced = exc.rcvd is not None and exc.rcvd.code == REPLACED_RUN_CODE
                log(f"/ws/ingest closed ({exc}).")
            except (OSError, WebSocketException, ValueError) as exc:
                log(f"/ws/ingest closed or unreachable ({exc!r}). Reconnecting in {RETRY_S:.0f} s.")
            self._ws = None
            if self._replaced:
                return
            await asyncio.sleep(RETRY_S)

    async def send_ws(self, message: dict) -> None:
        if self._replaced:
            raise RunReplaced
        ws = self._ws
        if ws is None:
            if not self._ws_warned:
                log("No /ws/ingest connection: this message is dropped (like a signal drop).")
                self._ws_warned = True
            return
        if message.get("type") == "gps_batch":
            message["sent_at"] = int(time.time() * 1000)  # stamped as late as possible: latency only
        try:
            await ws.send(json.dumps(message, separators=(",", ":")))
        except WebSocketException as exc:
            log(f"Could not send on /ws/ingest: {exc!r}")

    def poll_messages(self) -> list[dict]:
        messages, self._inbox = self._inbox, []
        return messages

    async def wait_for_clock(self, sim_now: str) -> None:
        """Until the backend has saved this clock. The socket has no replies, so ask /health."""
        wanted, end = datetime.fromisoformat(sim_now), time.monotonic() + CLOCK_WAIT_S
        while time.monotonic() < end:
            saved = (await self._request("GET", "/health")).get("sim_now")
            if saved and datetime.fromisoformat(saved) >= wanted:
                return
            await asyncio.sleep(0.005)
        log(f"The backend has not saved the clock {sim_now} after {CLOCK_WAIT_S:.0f} s; going on.")

    # --- REST -------------------------------------------------------------------------------

    async def _request(self, method: str, path: str, body: dict | None = None, params: dict | None = None,
                       timeout_s: float = REST_TIMEOUT_S) -> dict:
        try:
            response = await self._http.request(method, path, json=body, params=params, timeout=timeout_s)
        except httpx.TransportError as exc:
            raise BackendUnavailable(str(exc) or type(exc).__name__) from exc
        if response.is_success:
            return response.json() if response.content else {}
        raise _error_from(response)

    async def create_order(self, body: dict) -> dict:
        return await self._request("POST", "/api/orders", body)

    async def suggestions(self, order_id: str, mode: str) -> dict:
        return await self._request("POST", f"/api/orders/{order_id}/suggestions", {"mode": mode}, timeout_s=SUGGESTIONS_TIMEOUT_S)

    async def assign(self, order_id: str, driver_id: str, source: str) -> dict:
        return await self._request("POST", f"/api/orders/{order_id}/assign", {"driver_id": driver_id, "source": source})

    async def order_action(self, order_id: str, action: str, body: dict) -> dict:
        """action is accept, reject, pickup or deliver."""
        return await self._request("POST", f"/api/orders/{order_id}/{action}", body)

    async def get_driver(self, driver_id: str) -> dict:
        return await self._request("GET", f"/api/drivers/{driver_id}")


def _error_from(response: httpx.Response) -> BackendError:
    try:
        err = response.json()["error"]
        return BackendError(response.status_code, str(err["code"]), str(err["message"]))
    except (ValueError, KeyError, TypeError):
        return BackendError(response.status_code, "http_error", response.text[:200])
