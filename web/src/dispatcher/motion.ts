import type { LatLng } from "../contract";

/** A little longer than the 1 s between GPS points plus the 250 ms broadcast tick, so a marker never waits. */
export const MOVE_MS = 1250;
/** After this long without a point the marker jumps instead of sliding. */
export const GAP_MS = 3000;
/** Faster than any vehicle in the city (180 km/h), measured in simulated time. */
const MAX_SPEED_MPS = 50;
/** GPS noise can move a reading by up to 80 m each way, so small jumps are always allowed. */
const NOISE_ALLOWANCE_M = 200;

/** One marker's movement: from where it was drawn when the last point came, to that point. */
export interface Motion {
  from: LatLng;
  to: LatLng;
  /** Page time (ms) when the point came. */
  startMs: number;
  /** Simulated time of the point. */
  simMs: number | null;
  /** The marker did not slide: this point says nothing about the way the driver came. */
  jumped: boolean;
}

/** How far `b` is from `a`, in metres to the north and to the east. */
export function offsetMetres(a: LatLng, b: LatLng): { north: number; east: number } {
  const metresPerDegree = 111_320;
  const middleLat = (((a.lat + b.lat) / 2) * Math.PI) / 180;
  const north = (b.lat - a.lat) * metresPerDegree;
  const east = (b.lng - a.lng) * metresPerDegree * Math.cos(middleLat);
  return { north, east };
}

export function distanceMetres(a: LatLng, b: LatLng): number {
  const { north, east } = offsetMetres(a, b);
  return Math.hypot(north, east);
}

export function positionAt(motion: Motion, nowMs: number): LatLng {
  const progress = Math.min(1, Math.max(0, (nowMs - motion.startMs) / MOVE_MS));
  return {
    lat: motion.from.lat + (motion.to.lat - motion.from.lat) * progress,
    lng: motion.from.lng + (motion.to.lng - motion.from.lng) * progress,
  };
}

export function isMoving(motion: Motion, nowMs: number): boolean {
  return nowMs < motion.startMs + MOVE_MS;
}

/** Starts the next movement from where the marker is drawn now, or jumps when sliding would be a lie. */
export function moveTo(previous: Motion | null, point: LatLng, simMs: number | null, nowMs: number): Motion {
  const to = { lat: point.lat, lng: point.lng };
  const canSlide = previous && nowMs - previous.startMs <= GAP_MS && isPlausible(previous, to, simMs);
  return { from: canSlide ? positionAt(previous, nowMs) : to, to, startMs: nowMs, simMs, jumped: !canSlide };
}

function isPlausible(previous: Motion, to: LatLng, simMs: number | null): boolean {
  const simSeconds = simMs !== null && previous.simMs !== null ? (simMs - previous.simMs) / 1000 : 0;
  if (simSeconds < 0) return false; // the simulator was reset
  return distanceMetres(previous.to, to) <= NOISE_ALLOWANCE_M + MAX_SPEED_MPS * simSeconds;
}
