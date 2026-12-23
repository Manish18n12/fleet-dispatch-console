/** The direction a driver faces, worked out from its positions. docs/DESIGN.md section 6. */
import type { LatLng } from "../contract";
import { distanceMetres, offsetMetres, type Motion } from "./motion";

/** Ordinary GPS noise stays below this, so a parked driver keeps its direction. */
export const MIN_STEP_M = 25;
/** A bigger turn must be seen twice, so one bad reading cannot spin the arrow. */
export const MAX_TURN_DEG = 60;
export const TURN_MS = 300;

export interface Heading {
  /** The last point that was far enough from the one before it. */
  anchor: LatLng;
  /** Degrees clockwise from north, null while unknown. */
  degrees: number | null;
  /** A big turn seen once and not yet believed. */
  candidate: number | null;
  /** The drawn arrow turns from here to `degrees`, starting at `turnStartMs`. */
  turnFrom: number;
  turnStartMs: number;
}

/** Takes in the newest point of a movement. */
export function nextHeading(previous: Heading | null, { to, jumped }: Motion, nowMs: number): Heading {
  if (!previous || jumped) return { anchor: to, degrees: null, candidate: null, turnFrom: 0, turnStartMs: nowMs };
  if (distanceMetres(previous.anchor, to) < MIN_STEP_M) return previous;

  const seen = bearing(previous.anchor, to);
  const believed = [previous.degrees, previous.candidate].some((known) => known !== null && isNear(known, seen));
  if (previous.degrees !== null && !believed) return { ...previous, anchor: to, candidate: seen };
  const turnFrom = headingAt(previous, nowMs) ?? seen; // a first direction is shown at once
  return { anchor: to, degrees: seen, candidate: null, turnFrom, turnStartMs: nowMs };
}

/** The direction to draw now: turning steadily, the short way round. */
export function headingAt({ degrees, turnFrom, turnStartMs }: Heading, nowMs: number): number | null {
  if (degrees === null) return null;
  const progress = Math.min(1, Math.max(0, (nowMs - turnStartMs) / TURN_MS));
  return (turnFrom + turnBetween(turnFrom, degrees) * progress + 360) % 360;
}

function bearing(from: LatLng, to: LatLng): number {
  const { north, east } = offsetMetres(from, to);
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

/** From -180 to 180; positive is clockwise. */
function turnBetween(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

function isNear(a: number, b: number): boolean {
  return Math.abs(turnBetween(a, b)) <= MAX_TURN_DEG;
}
