import { describe, expect, it } from "vitest";
import type { Order } from "../contract";
import type { HelloMessage, Offer } from "./protocol";
import { applyItem, applyOrder, IDLE, workFromHello, workFromOffer } from "./work";

const point = { lat: 13, lng: 80 };
const offer: Offer = { order_id: "O00001", pickup: point, dropoff: point, deadline: "2026-12-23T05:00:00Z", expires_at: "2026-12-23T04:00:30Z" };
const order: Order = {
  id: "O00001", status: "assigned", pickup: point, dropoff: point, pickup_label: "Anna Salai", dropoff_label: "RK Mutt Road", zone_id: null, created_sim: "2026-12-23T04:00:00Z",
  deadline: offer.deadline, driver_id: "D0001", eta: null, delay_min: 0, at_risk: false, picked_up_sim: null,
  delivered_sim: null, distance_m: null, offer: null,
};
const pending = { ...order, offer: { assignment_id: 1, expires_at: offer.expires_at } };
const hello = (parts: Partial<HelloMessage>) =>
  ({ type: "hello", current_order: null, pending_offer: null, last_seq: 0, ...parts }) as HelloMessage;

describe("work", () => {
  it("goes offer, pickup, drop-off, idle, and refuses every other step", () => {
    const offered = workFromOffer(offer);
    const step = (kind: "accept" | "reject" | "picked_up") => ({ kind, order_id: "O00001" }) as const;
    const deliver = { kind: "delivered", order_id: "O00001", distance_m: 1 } as const;

    expect(applyItem(offered, step("picked_up"))).toBe(offered);
    expect(applyItem(offered, deliver)).toBe(offered);
    expect(applyItem(offered, { kind: "accept", order_id: "O00009" })).toBe(offered);
    expect(applyItem(offered, step("reject"))).toEqual(IDLE);

    const toPickup = applyItem(offered, step("accept"));
    expect(toPickup.phase).toBe("to_pickup");
    expect(applyItem(toPickup, step("accept"))).toBe(toPickup);
    expect(applyItem(toPickup, deliver)).toBe(toPickup);

    const toDropoff = applyItem(toPickup, step("picked_up"));
    expect(toDropoff.phase).toBe("to_dropoff");
    expect(applyItem(toDropoff, deliver)).toEqual(IDLE);
  });

  it("reads hello: pending_offer separates an offer from an accepted order", () => {
    expect(workFromHello(hello({ current_order: pending, pending_offer: offer })).phase).toBe("offered");
    expect(workFromHello(hello({ current_order: order })).phase).toBe("to_pickup");
    expect(workFromHello(hello({ current_order: { ...order, status: "picked_up" } })).phase).toBe("to_dropoff");
    expect(workFromHello(hello({}))).toEqual(IDLE);
  });

  it("updates the ETA without changing the step", () => {
    const work = applyOrder(applyOrder(IDLE, order), { ...order, eta: "2026-12-23T04:40:00Z", delay_min: 15 });
    expect(work).toMatchObject({ phase: "to_pickup", job: { eta: "2026-12-23T04:40:00Z", delay_min: 15 } });
    expect(applyOrder(workFromOffer(offer), pending).phase).toBe("offered");
  });

  it("ends the job when the order is closed, and ignores other orders", () => {
    const work = applyOrder(IDLE, order);
    expect(applyOrder(work, { ...order, status: "delivered" })).toEqual(IDLE);
    expect(applyOrder(work, { ...order, id: "O00002", status: "cancelled" })).toBe(work);
  });
});
