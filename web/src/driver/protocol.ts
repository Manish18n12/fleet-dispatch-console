/** Messages on /ws/driver/{driver_id}. CONTRACTS.md §4.3 is the source; change it first. */
import type { ClockState, Controller, Driver, LatLng, Order } from "../contract";

export interface Offer {
  order_id: string;
  pickup: LatLng;
  dropoff: LatLng;
  deadline: string;
  expires_at: string;
}

/** An order step the driver takes. */
export type ActionItem =
  | { kind: "accept" | "reject" | "picked_up"; order_id: string }
  | { kind: "delivered"; order_id: string; distance_m: number };

export type QueuedItem =
  | { kind: "gps"; lat: number; lng: number; accuracy_m: number }
  | ActionItem
  | { kind: "voice_note"; text: string };

export interface QueuedMessage {
  type: "queued";
  seq: number;
  sent_at: number;
  sim_ts: string;
  backlog: boolean;
  item: QueuedItem;
}

export type TabMessage = { type: "takeover"; tab_id: string } | { type: "release" } | QueuedMessage;

export interface HelloMessage extends ClockState {
  type: "hello";
  driver: Driver;
  current_order: Order | null;
  pending_offer: Offer | null;
  last_seq: number;
  /** Changes on every simulator reset. Orders and simulated time start again then. */
  run_id: string;
  /** The tab in charge, or null when the server knows none. */
  active_tab: string | null;
}

export interface AckMessage {
  type: "ack";
  seq: number;
  result: "applied" | "duplicate" | "rejected";
  error: { code: string; message: string } | null;
}

export type ServerMessage =
  | HelloMessage
  | AckMessage
  | ({ type: "offer" } & Offer)
  | { type: "offer_closed"; order_id: string; result: "expired" | "cancelled" }
  | { type: "order"; order: Order }
  | { type: "control"; controller: Controller; last_seq: number }
  | ({ type: "clock" } & ClockState)
  | { type: "replaced"; message: string }
  | { type: "error"; code: string; message?: string };

/** Close code the server uses when another tab took this driver over. */
export const REPLACED_CLOSE_CODE = 4001;
/** Close code for a driver that does not exist, for example after a reset with fewer drivers. */
export const UNKNOWN_DRIVER_CLOSE_CODE = 4404;
/** Length of the accept/reject window, in real time. */
export const OFFER_WINDOW_MS = 30_000;
export const MAX_NOTE_LENGTH = 1000;
