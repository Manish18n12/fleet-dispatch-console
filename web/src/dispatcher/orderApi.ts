import type { ApiError, LatLng, Order } from "../contract";
import { withOrderNames } from "../orderName";

const TIMEOUT_MS = 10_000;

export interface OrderDraftBody {
  pickup: LatLng;
  dropoff: LatLng;
  deadline: string;
}

export interface Failure {
  /** The server's error code, or "network" when nothing usable came back. */
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; failure: Failure };

export const createOrder = (body: OrderDraftBody): Promise<Result<Order>> => post("/api/orders", body);

/** Who chose the driver: the dispatcher alone, the AI's ranking, or the nearest driver rule. */
export type AssignSource = "manual" | "ai" | "rule";

export const assignOrder = (orderId: string, driverId: string, source: AssignSource = "manual"): Promise<Result<unknown>> =>
  post(`/api/orders/${encodeURIComponent(orderId)}/assign`, { driver_id: driverId, source });

export const cancelOrder = (orderId: string): Promise<Result<unknown>> =>
  post(`/api/orders/${encodeURIComponent(orderId)}/cancel`);

interface PostOptions {
  /** Cancels the request, instead of the usual time limit. */
  signal?: AbortSignal;
  /** What to say when nothing usable came back. */
  noAnswer?: string;
}

export async function post<T>(url: string, body?: unknown, options: PostOptions = {}): Promise<Result<T>> {
  const { signal = AbortSignal.timeout(TIMEOUT_MS), noAnswer } = options;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const answer: unknown = await response.json().catch(() => null);
    if (response.ok && answer !== null) return { ok: true, value: answer as T };
    return { ok: false, failure: readFailure(response.status, answer as ApiError | null) };
  } catch {
    return {
      ok: false,
      failure: { code: "network", message: noAnswer ?? "The server did not answer. Check the order before you try again." },
    };
  }
}

function readFailure(status: number, answer: ApiError | null): Failure {
  // Only the words people read change; the code stays as the server sent it.
  if (answer?.error?.message) return { code: answer.error.code, message: withOrderNames(answer.error.message) };
  return { code: "network", message: `The server answered ${status}. Try again.` };
}

const ADVICE: Record<string, string> = {
  driver_not_free: "Another dispatcher may have just taken them. Choose another driver.",
  driver_offline: "Choose a driver who is online.",
  order_not_open: "It may already be assigned or cancelled.",
  order_not_found: "It may be gone after a reset.",
  driver_not_found: "Choose another driver.",
};

/** The server's own words, plus what to do about it. */
export function explain({ code, message }: Failure): string {
  const advice = ADVICE[code];
  return advice ? `${message} ${advice}` : message;
}
