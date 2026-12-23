/** Latency of GPS points: page clock minus `sent_at`, in real milliseconds. */

const MAX_BUCKET_MS = 60_000;
export const WINDOW_MS = 30_000;

export interface LatencyStats {
  count: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface TotalLatencyStats extends LatencyStats {
  /** Samples below 0 ms, counted as 0. More than a few means the two clocks disagree. */
  negative: number;
  /** Page time (epoch ms) when counting started. */
  since: number;
}

/** Nearest-rank percentile: the smallest value that at least `fraction` of the samples do not exceed. */
export function percentile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}

/** Every sample since the page loaded, as counts per millisecond, so memory stays fixed for any run length. */
export class LatencyHistogram {
  private buckets = new Uint32Array(MAX_BUCKET_MS + 1);
  private count = 0;
  private negative = 0;
  private max: number | null = null;

  constructor(private since: number = Date.now()) {}

  add(ms: number): void {
    const value = Math.max(0, Math.round(ms));
    if (ms < 0) this.negative += 1;
    this.buckets[Math.min(value, MAX_BUCKET_MS)] += 1;
    this.count += 1;
    this.max = Math.max(this.max ?? 0, value);
  }

  reset(since: number = Date.now()): void {
    this.buckets.fill(0);
    this.count = 0;
    this.negative = 0;
    this.max = null;
    this.since = since;
  }

  stats(): TotalLatencyStats {
    return {
      count: this.count,
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      max: this.max,
      negative: this.negative,
      since: this.since,
    };
  }

  private percentile(fraction: number): number | null {
    if (this.count === 0) return null;
    const rank = Math.ceil(fraction * this.count);
    let seen = 0;
    const bucket = this.buckets.findIndex((n) => (seen += n) >= rank);
    // The last bucket holds everything slower than 60 s; the real maximum is the honest answer there.
    return bucket === MAX_BUCKET_MS ? this.max : bucket;
  }
}

/** The last 30 seconds, for the meter on screen. */
export class RollingLatency {
  private samples: { atMs: number; ms: number }[] = [];

  add(ms: number, nowMs: number): void {
    this.samples.push({ atMs: nowMs, ms: Math.max(0, Math.round(ms)) });
  }

  /** Also drops old samples. The page calls this twice a second, which keeps the list short. */
  stats(nowMs: number): LatencyStats {
    this.samples = this.samples.filter((sample) => sample.atMs > nowMs - WINDOW_MS);
    const sorted = this.samples.map((sample) => sample.ms).sort((a, b) => a - b);
    return {
      count: sorted.length,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      max: sorted.at(-1) ?? null,
    };
  }
}

/**
 * `window.__fleetLatency`: how a measuring script reads the numbers.
 *   window.__fleetLatency.reset()  start counting from zero
 *   window.__fleetLatency.read()   {count, p50, p95, max, negative, since} over ALL samples since then
 */
export interface LatencyProbe {
  read(): TotalLatencyStats;
  reset(): void;
}

declare global {
  interface Window {
    __fleetLatency?: LatencyProbe;
  }
}
