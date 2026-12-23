import { useCallback, useEffect, useState } from "react";
import type { Suggestions } from "../contract";
import { fetchSuggestions, SUGGEST_TIMEOUT_MS } from "./aiApi";

export type SuggestionsState =
  | { status: "loading" }
  | { status: "ready"; value: Suggestions }
  | { status: "error"; message: string };

/**
 * Asks once for one order, and again only on `refresh`. Leaving cancels the request, so a late answer
 * is never shown for another order.
 */
export function useSuggestions(orderId: string): { state: SuggestionsState; refresh: () => void } {
  const [state, setState] = useState<SuggestionsState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    setState({ status: "loading" });
    // Waiting one tick lets React StrictMode's mount-unmount-mount ask once: every question costs AI quota.
    const start = setTimeout(async () => {
      timeout = setTimeout(() => request.abort(), SUGGEST_TIMEOUT_MS);
      const result = await fetchSuggestions(orderId, request.signal);
      clearTimeout(timeout);
      if (cancelled) return;
      setState(result.ok ? { status: "ready", value: result.value } : { status: "error", message: result.failure.message });
    }, 0);
    let cancelled = false;
    return () => {
      cancelled = true;
      clearTimeout(start);
      clearTimeout(timeout);
      request.abort();
    };
  }, [orderId, attempt]);

  const refresh = useCallback(() => setAttempt((count) => count + 1), []);
  return { state, refresh };
}
