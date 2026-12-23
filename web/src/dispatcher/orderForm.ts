import type { LatLng } from "../contract";
import type { OrderDraftBody } from "./orderApi";
import { formatSimClock } from "./simClock";

export type PointField = "pickup" | "dropoff";

/** The form's text exactly as typed, so nothing is lost when the server refuses it. */
export interface Draft {
  pickup: string;
  dropoff: string;
  /** "HH:MM" of simulated Chennai time. */
  time: string;
}

export type DraftErrors = Partial<Record<keyof Draft, string>>;

export const EMPTY_DRAFT: Draft = { pickup: "", dropoff: "", time: "" };

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const NUMBER = String.raw`\s*(-?\d+(?:\.\d+)?)\s*`;
const POINT = new RegExp(`^${NUMBER},${NUMBER}$`);

export function parsePoint(text: string): LatLng | null {
  const match = POINT.exec(text);
  if (!match) return null;
  const [lat, lng] = [Number(match[1]), Number(match[2])];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

export const formatPoint = ({ lat, lng }: LatLng): string => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/** The time field's value `minutes` from now, rounded up to a whole minute. */
export function timeAfter(simNow: number, minutes: number): string {
  return formatSimClock(Math.ceil(simNow / 60_000) * 60_000 + minutes * 60_000);
}

/** The next time the clock shows `time`. More than half a day back means tomorrow, not the past. */
function deadlineMs(time: string, simNow: number): number {
  const day = new Date(simNow + IST_OFFSET_MS).toISOString().slice(0, 10);
  const today = Date.parse(`${day}T${time}:00+05:30`);
  return simNow - today > DAY_MS / 2 ? today + DAY_MS : today;
}

const toChennaiIso = (ms: number): string => `${new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 19)}+05:30`;

export function checkDraft(
  draft: Draft,
  simNow: number,
): { body: OrderDraftBody; errors: null } | { body: null; errors: DraftErrors } {
  const pickup = parsePoint(draft.pickup);
  const dropoff = parsePoint(draft.dropoff);
  const deadline = /^\d\d:\d\d$/.test(draft.time) ? deadlineMs(draft.time, simNow) : null;
  if (pickup && dropoff && deadline !== null && deadline > simNow) {
    return { body: { pickup, dropoff, deadline: toChennaiIso(deadline) }, errors: null };
  }
  const errors: DraftErrors = {};
  const pointHelp = "Pick a point on the map, or type it like 13.0418, 80.2341.";
  if (!pickup) errors.pickup = pointHelp;
  if (!dropoff) errors.dropoff = pointHelp;
  if (deadline === null) errors.time = "Set the time to deliver by.";
  else if (deadline <= simNow) errors.time = "That time has passed. Choose a later one.";
  return { body: null, errors };
}
