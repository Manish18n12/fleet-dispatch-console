import type { ApiError, LineString } from "../contract";

/** How far back the trail goes, in simulated minutes. */
export const TRAIL_MINUTES = 30;

export const fetchRoute = (driverId: string, signal: AbortSignal): Promise<LineString | null> =>
  fetchLine(`/api/drivers/${encodeURIComponent(driverId)}/route`, signal);

export const fetchTrail = (driverId: string, signal: AbortSignal): Promise<LineString | null> =>
  fetchLine(`/api/drivers/${encodeURIComponent(driverId)}/trail?minutes=${TRAIL_MINUTES}`, signal);

/** Both answers carry `line`; null means there is nothing to draw. */
async function fetchLine(url: string, signal: AbortSignal): Promise<LineString | null> {
  const response = await fetch(url, { signal });
  const body = (await response.json().catch(() => null)) as (Partial<ApiError> & { line?: unknown }) | null;
  if (!response.ok) throw new Error(body?.error?.message ?? `The server answered ${response.status}.`);
  if (body?.line === null) return null;
  if (!isLineString(body?.line)) throw new Error("The server sent a line this page cannot read.");
  return body.line;
}

function isLineString(line: unknown): line is LineString {
  return (
    typeof line === "object" && line !== null && "type" in line && line.type === "LineString" &&
    "coordinates" in line && Array.isArray(line.coordinates)
  );
}
