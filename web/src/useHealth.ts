import { useEffect, useState } from "react";

export type Health =
  | { state: "loading" }
  | { state: "ok"; simNow: string | null }
  | { state: "error"; message: string };

/** Asks the backend whether it can reach the database. */
export function useHealth(): Health {
  const [health, setHealth] = useState<Health>({ state: "loading" });

  useEffect(() => {
    let cancelled = false;
    fetch("/health")
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok || !body.db) throw new Error("The backend cannot reach the database.");
        if (!cancelled) setHealth({ state: "ok", simNow: body.sim_now });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : "The backend is not reachable.";
        if (!cancelled) setHealth({ state: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return health;
}
