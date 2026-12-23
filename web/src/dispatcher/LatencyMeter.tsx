import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { WINDOW_MS, type LatencyStats } from "./latency";

const TARGET_MS = 2000; // docs/brief.txt: map updates within 2 seconds of a GPS update
const WINDOW_S = WINDOW_MS / 1000;

/** One line in the header; the details open on click. */
export default function LatencyMeter({ latency }: { latency: LatencyStats }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const root = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, root, button, () => setOpen(false));
  const { p95 } = latency;
  return (
    <section ref={root} className="latency-meter" aria-label="Update latency">
      <button
        ref={button}
        type="button"
        className="latency-line"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
      >
        Update latency <span>p95</span>{" "}
        <span className={p95 !== null && p95 > TARGET_MS ? "latency-value over-target" : "latency-value"}>
          {p95 === null ? "–" : `${p95} ms`}
        </span>
      </button>
      <div id={detailsId} className="latency-details" hidden={!open}>
        {open && <Details latency={latency} />}
      </div>
    </section>
  );
}

function Details({ latency: { p50, p95, count } }: { latency: LatencyStats }) {
  return (
    <>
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
    </>
  );
}

/** Escape and a click outside close the details. Focus goes back to the button, unless something else took it. */
function useDismiss(
  open: boolean,
  root: RefObject<HTMLElement | null>,
  button: RefObject<HTMLButtonElement | null>,
  close: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // the right panel also listens for Escape, and must stay open
      close();
      button.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      close();
      if (document.activeElement === document.body) button.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick, true);
    };
  });
}
