import { useCallback, useEffect, useState } from "react";
import type { LineString } from "../contract";
import { fetchRoute, fetchTrail } from "./driverApi";

export const REFRESH_LINES_MS = 5000;
const TIMEOUT_MS = 10_000;

export interface DriverLines {
  /** Undefined while not loaded yet, null when there is nothing to draw. */
  route: LineString | null | undefined;
  trail: LineString | null | undefined;
  error: string | null;
}

export const NO_LINES: DriverLines = { route: undefined, trail: undefined, error: null };

type Answer = PromiseSettledResult<LineString | null>;
type Loaded = DriverLines & { driverId: string };

/**
 * The route and trail of the open driver: read at once, every 5 s, and again when `changeKey` changes.
 * Restarting the effect cancels the running request, so an answer for another driver or state is never used.
 */
export function useDriverLines(driverId: string | null, changeKey: string): { lines: DriverLines; retry: () => void } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!driverId) return setLoaded(null);
    let running: AbortController | null = null;
    let stopped = false;
    const load = async () => {
      if (running) return; // never two at once
      const request = (running = new AbortController());
      const timeout = setTimeout(() => request.abort(new Error("The server did not answer in time.")), TIMEOUT_MS);
      const [route, trail] = await Promise.allSettled([
        fetchRoute(driverId, request.signal),
        fetchTrail(driverId, request.signal),
      ]);
      clearTimeout(timeout);
      running = null;
      if (!stopped) setLoaded((previous) => merge(previous, driverId, route, trail));
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_LINES_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      running?.abort();
    };
  }, [driverId, changeKey, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return { lines: loaded && loaded.driverId === driverId ? loaded : NO_LINES, retry };
}

/** A failed read keeps the last good line. The same object comes back when nothing changed, so the map rests. */
function merge(previous: Loaded | null, driverId: string, route: Answer, trail: Answer): Loaded {
  const before = previous?.driverId === driverId ? previous : { ...NO_LINES, driverId };
  const next: Loaded = {
    driverId,
    route: keep(before.route, route),
    trail: keep(before.trail, trail),
    error: failureOf(route) ?? failureOf(trail),
  };
  const same = next.route === before.route && next.trail === before.trail && next.error === before.error;
  return same && previous === before ? previous : next;
}

function keep(before: DriverLines["route"], answer: Answer): DriverLines["route"] {
  if (answer.status === "rejected") return before;
  return JSON.stringify(answer.value) === JSON.stringify(before) ? before : answer.value;
}

function failureOf(answer: Answer): string | null {
  if (answer.status === "fulfilled") return null;
  const reason: unknown = answer.reason;
  // A TypeError is the browser saying it reached nobody; its own words would not help.
  if (reason instanceof Error && !(reason instanceof TypeError)) return reason.message;
  return "The server did not answer.";
}
