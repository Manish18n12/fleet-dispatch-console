"""REST for the AI features (CONTRACTS.md section 2): suggestions, copilot and incidents."""

from typing import Any

from fastapi import APIRouter, Request

from app.api.orders import OrderId
from app.schemas import CopilotRequest, IncidentRequest, SuggestionsRequest
from app.services import incidents
from app.services.ai.copilot import CopilotAnswer, answer_question
from app.services.ai.road_eta import RoadSearch
from app.services.ai.suggestions import Suggestions, suggest_drivers

router = APIRouter(prefix="/api")
Json = dict[str, Any]


@router.post("/orders/{order_id}/suggestions")
async def suggestions(order_id: OrderId, body: SuggestionsRequest, request: Request) -> Suggestions:
    state = request.app.state
    return await suggest_drivers(state.pool, state.llm, RoadSearch(state.roads), order_id, body.mode)


@router.post("/copilot")
async def copilot(body: CopilotRequest, request: Request) -> CopilotAnswer:
    return await answer_question(request.app.state.pool, request.app.state.llm, body.question)


@router.get("/incidents")
async def list_incidents(request: Request) -> list[Json]:
    async with request.app.state.pool.acquire() as conn:
        return await incidents.read_incidents(conn)


@router.post("/incidents", status_code=201)
async def report(body: IncidentRequest, request: Request) -> Json:
    state = request.app.state
    async with state.pool.acquire() as conn:
        await incidents.check_report(conn, body.driver_id, body.sim_ts)
    reported = await incidents.report_incident(state.pool, state.llm, body.driver_id, body.text, body.sim_ts)
    for order in reported.orders:  # after the commit: each driver page shows the new ETA
        state.tabs.send_order(order["driver_id"], order)
    return {**reported.incident, "affected_orders": reported.affected_orders}
