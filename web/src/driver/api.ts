/** REST calls the driver page needs (CONTRACTS.md §2). */
import type { Driver, LatLng, LineString } from "../contract";

export interface Route {
  line: LineString;
  distance_m: number;
  /** Driving time in simulated seconds, with the same road speeds as the ETA. */
  duration_s: number;
}

const REQUEST_TIMEOUT_MS = 8000;
const DRIVER_ID = /^D\d{4,5}$/;

const latLng = (point: LatLng) => `${point.lat},${point.lng}`;

function get(url: string): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

/** Returns null when no such driver exists. Throws when the server cannot answer. */
export async function fetchDriver(base: string, driverId: string): Promise<Driver | null> {
  if (!DRIVER_ID.test(driverId)) return null;
  const res = await get(`${base}/api/drivers/${driverId}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The server answered with status ${res.status}.`);
  return res.json();
}

export async function fetchRoute(base: string, from: LatLng, to: LatLng): Promise<Route> {
  const res = await get(`${base}/api/route?from=${latLng(from)}&to=${latLng(to)}`);
  if (!res.ok) throw new Error(`No route: status ${res.status}.`);
  return res.json();
}
