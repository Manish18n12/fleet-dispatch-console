/** What the driver has to do now. Pure functions, so every step is easy to test. */
import type { LatLng, Order } from "../contract";
import type { HelloMessage, Offer, QueuedItem } from "./protocol";

export interface Job {
  order_id: string;
  pickup: LatLng;
  dropoff: LatLng;
  deadline: string;
  eta: string | null;
  delay_min: number;
  at_risk: boolean;
}

export type Work =
  | { phase: "idle" }
  | { phase: "offered"; job: Job; expires_at: string }
  | { phase: "to_pickup"; job: Job }
  | { phase: "to_dropoff"; job: Job };

export const IDLE: Work = { phase: "idle" };

export function orderIdOf(work: Work): string | null {
  return work.phase === "idle" ? null : work.job.order_id;
}

export function workFromOffer(offer: Offer): Work {
  const { order_id, pickup, dropoff, deadline, expires_at } = offer;
  const job = { order_id, pickup, dropoff, deadline, eta: null, delay_min: 0, at_risk: false };
  return { phase: "offered", job, expires_at };
}

function jobFromOrder(order: Order): Job {
  const { id, pickup, dropoff, deadline, eta, delay_min, at_risk } = order;
  return { order_id: id, pickup, dropoff, deadline, eta, delay_min, at_risk };
}

export function workFromHello(hello: HelloMessage): Work {
  // An order is "assigned" both before and after the driver accepts; only pending_offer tells them apart.
  if (hello.pending_offer) return workFromOffer(hello.pending_offer);
  const order = hello.current_order;
  if (order?.status === "assigned") return { phase: "to_pickup", job: jobFromOrder(order) };
  if (order?.status === "picked_up") return { phase: "to_dropoff", job: jobFromOrder(order) };
  return IDLE;
}

/** Applies an `order` message: the order's status or ETA changed on the server. */
export function applyOrder(work: Work, order: Order): Work {
  const isCurrent = orderIdOf(work) === order.id;
  if (order.status === "picked_up") return { phase: "to_dropoff", job: jobFromOrder(order) };
  if (order.status === "assigned") {
    if (order.offer === null) return { phase: "to_pickup", job: jobFromOrder(order) };
    return isCurrent && work.phase !== "idle" ? { ...work, job: jobFromOrder(order) } : work;
  }
  return isCurrent ? IDLE : work;
}

/**
 * Applies one of the driver's own steps. A step that is not allowed now returns the same object,
 * so callers can test `applyItem(work, item) === work`.
 */
export function applyItem(work: Work, item: QueuedItem): Work {
  if (item.kind === "gps" || item.kind === "voice_note") return work;
  if (work.phase === "idle" || work.job.order_id !== item.order_id) return work;
  if (work.phase === "offered" && item.kind === "accept") return { phase: "to_pickup", job: work.job };
  if (work.phase === "offered" && item.kind === "reject") return IDLE;
  if (work.phase === "to_pickup" && item.kind === "picked_up") return { phase: "to_dropoff", job: work.job };
  if (work.phase === "to_dropoff" && item.kind === "delivered") return IDLE;
  return work;
}
