import { useCallback, useEffect, useRef, useState } from "react";
import type { ZoneCollection } from "../contract";

export type ZonesState =
  | { state: "loading" }
  | { state: "ready"; zones: ZoneCollection }
  | { state: "error"; message: string };

async function fetchZones(signal: AbortSignal): Promise<ZoneCollection> {
  const response = await fetch("/api/zones", { signal });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error?.message ?? `The server answered ${response.status}.`);
  if (body?.type !== "FeatureCollection" || !Array.isArray(body.features)) {
    throw new Error("The server sent zones in a form this page cannot read.");
  }
  return body;
}

/** Loads the zones. A failed load is tried again whenever the live connection comes up. */
export function useZones(isLive: boolean): { zones: ZonesState; retry: () => void } {
  const [zones, setZones] = useState<ZonesState>({ state: "loading" });
  const request = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setZones({ state: "loading" });
    fetchZones(current.signal)
      .then((collection) => setZones({ state: "ready", zones: collection }))
      .catch((error: unknown) => {
        if (current.signal.aborted) return;
        setZones({ state: "error", message: error instanceof Error ? error.message : "Unknown problem." });
      });
  }, []);

  useEffect(() => {
    load();
    return () => request.current?.abort();
  }, [load]);

  // Depends on the connection only: retrying on every failure would hammer a broken server.
  const failed = useRef(false);
  failed.current = zones.state === "error";
  useEffect(() => {
    if (isLive && failed.current) load();
  }, [isLive, load]);

  return { zones, retry: load };
}
