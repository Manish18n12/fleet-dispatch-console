import { WINDOW_MS, type LatencyStats } from "./latency";

const TARGET_MS = 2000; // docs/brief.txt: map updates within 2 seconds of a GPS update
const WINDOW_S = WINDOW_MS / 1000;

export default function LatencyMeter({ latency }: { latency: LatencyStats }) {
  const { p50, p95, count } = latency;
  return (
    <section className="latency-meter" aria-label="Update latency">
      <h2>Update latency</h2>
      {p50 === null || p95 === null ? (
        <p className="hint">No GPS updates in the last {WINDOW_S} seconds, so there is nothing to measure.</p>
      ) : (
        <>
          <dl className="latency">
            <dt>p50</dt>
            <dd>{p50} ms</dd>
            <dt>p95</dt>
            <dd className={p95 > TARGET_MS ? "over-target" : undefined}>{p95} ms</dd>
          </dl>
          <p className="hint">
            {count.toLocaleString("en-IN")} updates in the last {WINDOW_S} seconds.{" "}
            {p95 > TARGET_MS ? <strong>Slower than the 2 second target.</strong> : "Target: under 2 seconds."}
          </p>
        </>
      )}
    </section>
  );
}
