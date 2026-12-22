import { useEffect, useState, useSyncExternalStore } from "react";
import { DriverSession, type SessionOptions, type SessionState } from "./session";

/** Runs one session while the page is open. */
export function useDriverSession(
  driverId: string,
  options?: SessionOptions,
): { session: DriverSession; state: SessionState } {
  const [session, setSession] = useState(() => new DriverSession(driverId, options));

  useEffect(() => {
    // A stopped session cannot start again, so every mount gets its own (StrictMode mounts twice).
    const current = new DriverSession(driverId, options);
    setSession(current);
    void current.start();
    return () => current.stop();
  }, [driverId, options]);

  const state = useSyncExternalStore(session.subscribe, session.getState);
  return { session, state };
}
