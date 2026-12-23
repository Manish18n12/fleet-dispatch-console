"""REST for orders (CONTRACTS.md section 2). Thin on purpose: the rules are in services/."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Path, Request

from app.schemas import AssignRequest, DeliverRequest, DriverStep, OrderCreate
from app.services import assignment, orders
from app.services.views import read_orders
from app.timeutil import iso

router = APIRouter(prefix="/api/orders")
OrderId = Annotated[str, Path(pattern=r"^O[0-9]{5}$")]
OrderStatus = Literal["created", "assigned", "picked_up", "delivered", "cancelled"]
Json = dict[str, Any]


@router.get("")
async def list_orders(request: Request, status: OrderStatus | None = None) -> list[Json]:
    async with request.app.state.pool.acquire() as conn:
        return await read_orders(conn, status)


@router.post("", status_code=201)
async def create(body: OrderCreate, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        return await orders.create_order(conn, request.app.state.roads, body)


@router.post("/{order_id}/assign")
async def assign(order_id: OrderId, body: AssignRequest, request: Request) -> Json:
    state = request.app.state
    async with state.pool.acquire() as conn:
        done = await assignment.assign_order(conn, state.roads, order_id, body.driver_id, body.source)
    if done.controller == "sim":  # after the commit: the driver must never hear about an offer that was undone
        await state.simulators.send_offer(done.order)
    state.tabs.send_offer(done.order)  # a page that only looks at this driver sees it too
    return {"order": done.order, "assignment_id": done.assignment_id, "expires_at": iso(done.expires_at)}


@router.post("/{order_id}/accept")
async def accept(order_id: OrderId, body: DriverStep, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        order = await assignment.accept_offer(conn, request.app.state.roads, order_id, body.driver_id, body.sim_ts)
    request.app.state.tabs.send_order(body.driver_id, order)
    return order


@router.post("/{order_id}/reject")
async def reject(order_id: OrderId, body: DriverStep, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        order = await assignment.reject_offer(conn, order_id, body.driver_id, body.sim_ts)
    request.app.state.tabs.send_order(body.driver_id, order)
    return order


@router.post("/{order_id}/pickup")
async def pickup(order_id: OrderId, body: DriverStep, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        order = await orders.pick_up(conn, request.app.state.roads, order_id, body.driver_id, body.sim_ts)
    request.app.state.tabs.send_order(body.driver_id, order)
    return order


@router.post("/{order_id}/deliver")
async def deliver(order_id: OrderId, body: DeliverRequest, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        order = await orders.deliver(conn, order_id, body.driver_id, body.sim_ts, body.distance_m)
    request.app.state.tabs.send_order(body.driver_id, order)
    return order


@router.post("/{order_id}/cancel")
async def cancel(order_id: OrderId, request: Request) -> Json:
    async with request.app.state.pool.acquire() as conn:
        return await orders.cancel_order(conn, order_id)
