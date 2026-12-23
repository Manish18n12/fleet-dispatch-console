/**
 * Calls `onTick` about every `intervalMs`. The timer lives in a worker because browsers slow page timers
 * in hidden tabs (down to one per minute), and the server calls a driver offline after 10 silent seconds.
 */
export function startTicker(onTick: () => void, intervalMs: number): () => void {
  if (typeof Worker === "undefined") {
    const timer = setInterval(onTick, intervalMs);
    return () => clearInterval(timer);
  }
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${intervalMs})`]));
  const worker = new Worker(url);
  worker.onmessage = onTick;
  return () => {
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}
