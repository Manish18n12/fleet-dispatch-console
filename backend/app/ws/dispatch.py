"""/ws/dispatch: the live feed for dispatcher pages."""

from typing import Annotated

from fastapi import APIRouter, Query, WebSocket

router = APIRouter()


@router.websocket("/ws/dispatch")
async def dispatch_socket(
    ws: WebSocket, last_event_id: Annotated[int | None, Query(ge=0, lt=2**63)] = None
) -> None:
    await ws.accept()
    await ws.app.state.hub.serve(ws, last_event_id)
