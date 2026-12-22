import type { FleetCounts } from "./fleet";
import { WINDOW_MS, type LatencyStats } from "./latency";
import { OFFLINE_OPACITY, STATUS_COLOURS } from "./palette";

const TARGET_MS = 2000; // docs/brief.txt: map updates within 2 seconds of a GPS update
const WINDOW_S = WINDOW_MS / 1000;

export function DriverLegend({ counts, loading }: { counts: FleetCounts; loading: boolean }) {
  const rows = [
    { label: "Free", count: counts.free, colour: STATUS_COLOURS.free },
    { label: "Offer sent", count: counts.offered, colour: STATUS_COLOURS.offered },
    { label: "Busy", count: counts.busy, colour: STATUS_COLOURS.busy },
  ];
  const shown = (count: number) => (loading ? "–" : count);
  return (
    <section aria-label="Drivers">
      <h2>Drivers</h2>
      <p className="figure">
        {shown(counts.online)} <small>of {shown(counts.total)} online</small>
      </p>
      <ul className="legend">
        {rows.map(({ label, count, colour }) => (
          <li key={label}>
            <i style={{ background: colour }} />
            {label}
            <b>{shown(count)}</b>
          </li>
        ))}
        <li>
          <span className="offline-dots" style={{ opacity: OFFLINE_OPACITY }}>
            {rows.map(({ label, colour }) => (
              <i key={label} style={{ background: colour }} />
            ))}
          </span>
          Offline, faded
          <b>{shown(counts.offline)}</b>
        </li>
      </ul>
      <p className="hint">Offline means no GPS for 10 seconds.</p>
    </section>
  );
}

export function LatencyMeter({ latency }: { latency: LatencyStats }) {
  const { p50, p95, count } = latency;
  return (
    <section aria-label="Update latency">
      <h2>Update latency</h2>
      {p50 === null || p95 === null ? (
        <p className="hint">No GPS updates in the last {WINDOW_S} seconds, so there is nothing to measure.</p>
      ) : (
        <>
          <dl className="latency">
            <div>
              <dt>p50</dt>
              <dd>{p50} ms</dd>
            </div>
            <div>
              <dt>p95</dt>
              <dd className={p95 > TARGET_MS ? "over-target" : undefined}>{p95} ms</dd>
            </div>
          </dl>
          <p className="hint">
            {count.toLocaleString("en-IN")} updates in the last {WINDOW_S} seconds.{" "}
            {p95 > TARGET_MS ? "Slower than the 2 second target." : "Target: under 2 seconds."}
          </p>
        </>
      )}
    </section>
  );
}
