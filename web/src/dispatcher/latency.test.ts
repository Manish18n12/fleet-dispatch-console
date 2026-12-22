import { describe, expect, it } from "vitest";
import { LatencyHistogram, percentile, RollingLatency, WINDOW_MS } from "./latency";

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 0.5)).toBe(50);
    expect(percentile(hundred, 0.95)).toBe(95);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe("LatencyHistogram", () => {
  it("has no numbers before the first sample", () => {
    expect(new LatencyHistogram(5).stats()).toEqual({
      count: 0, p50: null, p95: null, max: null, negative: 0, since: 5,
    });
  });

  it("gives the same answer as sorting every sample", () => {
    const histogram = new LatencyHistogram();
    const samples = Array.from({ length: 5000 }, (_, i) => (i * 7919) % 1777);
    samples.forEach((ms) => histogram.add(ms));
    const sorted = [...samples].sort((a, b) => a - b);
    expect(histogram.stats()).toMatchObject({
      count: 5000,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      max: sorted.at(-1),
    });
  });

  it("keeps the true maximum for very slow samples and counts negative ones", () => {
    const histogram = new LatencyHistogram();
    histogram.add(-3);
    expect(histogram.stats()).toMatchObject({ p50: 0, max: 0, negative: 1 });
    histogram.add(75_000);
    histogram.add(80_000);
    expect(histogram.stats()).toMatchObject({ count: 3, p95: 80_000, max: 80_000 });
  });

  it("starts again after reset", () => {
    const histogram = new LatencyHistogram(0);
    histogram.add(100);
    histogram.reset(9);
    expect(histogram.stats()).toMatchObject({ count: 0, p50: null, max: null, since: 9 });
  });
});

describe("RollingLatency", () => {
  it("forgets samples older than the window", () => {
    const rolling = new RollingLatency();
    rolling.add(900, 0);
    rolling.add(100, 10_000);
    expect(rolling.stats(10_000)).toEqual({ count: 2, p50: 100, p95: 900, max: 900 });
    expect(rolling.stats(WINDOW_MS)).toEqual({ count: 1, p50: 100, p95: 100, max: 100 });
    expect(rolling.stats(WINDOW_MS + 10_000)).toEqual({ count: 0, p50: null, p95: null, max: null });
  });
});
