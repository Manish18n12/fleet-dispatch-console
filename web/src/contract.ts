/** The JSON shapes from CONTRACTS.md, shared by the dispatcher and driver pages. Change CONTRACTS.md first. */

export interface LatLng {
  lat: number;
  lng: number;
}

/** GeoJSON: coordinates are [lng, lat]. */
export interface LineString {
  type: "LineString";
  coordinates: [number, number][];
}

export interface ZoneCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "Polygon"; coordinates: [number, number][][] };
    properties: { id: string; name: string };
  }[];
}

export type DriverStatus = "free" | "offered" | "busy";
export type Controller = "sim" | "human";
export type OrderStatus = "created" | "assigned" | "picked_up" | "delivered" | "cancelled";

export interface Driver {
  id: string;
  name: string;
  status: DriverStatus;
  controller: Controller;
  online: boolean;
  loc: LatLng | null;
  sim_ts: string | null;
  zone_id: string | null;
  current_order_id: string | null;
}

export interface Order {
  id: string;
  status: OrderStatus;
  pickup: LatLng;
  dropoff: LatLng;
  /** Nearest road name, or the zone name. From the server, so show it as text. */
  pickup_label: string;
  dropoff_label: string;
  zone_id: string | null;
  created_sim: string;
  deadline: string;
  driver_id: string | null;
  eta: string | null;
  delay_min: number;
  at_risk: boolean;
  picked_up_sim: string | null;
  delivered_sim: string | null;
  distance_m: number | null;
  offer: { assignment_id: number; expires_at: string } | null;
}

export interface Incident {
  id: string;
  driver_id: string;
  type: "traffic" | "accident" | "road_closed" | "vehicle_issue" | "weather" | "customer" | "other";
  location_text: string | null;
  loc: LatLng;
  expected_delay_min: number;
  raw_text: string;
  source: "llm" | "rule";
  sim_ts: string;
  affected_order_ids: string[];
}

/** Payload of `order.rejected` and `order.offer_expired`: the order has no driver any more. */
export interface ReturnedOrder extends Order {
  previous_driver_id: string;
}

export interface ApiError {
  error: { code: string; message: string };
}

/** CONTRACTS.md §4.2, one entry in a `locations` message. */
export interface DriverLocation {
  id: string;
  lat: number;
  lng: number;
  sim_ts: string;
  sent_at: number;
  backlog: boolean;
}

export interface ClockState {
  sim_now: string;
  speed: number;
  paused: boolean;
}

export type DispatchMessage =
  | ({ type: "hello" } & ClockState)
  | { type: "snapshot"; last_event_id: number; drivers: Driver[]; orders: Order[]; incidents: Incident[] }
  | { type: "locations"; server_sent_at: number; drivers: DriverLocation[] }
  | { type: "event"; event_id: number; event_type: string; sim_ts: string | null; payload: unknown }
  | ({ type: "clock" } & ClockState)
  | { type: "ping" }
  | { type: "error"; code: string; message?: string };

/** CONTRACTS.md §2.2. `rule_fallback` means the AI was asked and did not answer. */
export interface Suggestion {
  rank: number;
  driver_id: string;
  eta_to_pickup_min: number;
  distance_to_pickup_m: number;
  /** Negative when the order would be late. */
  deadline_slack_min: number;
  reason: string;
}

export interface Suggestions {
  order_id: string;
  source: "llm" | "rule" | "rule_fallback";
  /** Which model ranked them; null when the rule did. */
  model: string | null;
  suggestions: Suggestion[];
}

/** CONTRACTS.md §2.3. */
export interface CopilotAnswer {
  answer: string;
  ids: { drivers: string[]; orders: string[]; zones: string[] };
  tool_calls: { name: string; args: Record<string, unknown> }[];
  source: "llm" | "rule_fallback" | "rejected";
  sim_now: string;
}

/** Payload of `order.eta_updated`. */
export interface EtaUpdate {
  order_id: string;
  old_eta: string | null;
  new_eta: string | null;
  delay_min: number;
  incident_id: string;
}
