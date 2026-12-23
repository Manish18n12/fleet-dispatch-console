import type { ReactNode } from "react";
import type { Order } from "../contract";
import Notice from "../Notice";
import { orderName, withOrderNames } from "../orderName";
import type { DriverActivity, DriverSummary } from "./fleet";
import Panel from "./Panel";
import { formatSimTime } from "./simClock";
import type { DriverLines } from "./useDriverLines";

export const ACTIVITY_WORDS: Record<DriverActivity, string> = {
  free: "Free",
  offered: "Offered",
  busy: "Busy",
  offline: "Offline",
};

interface Props {
  driverId: string;
  /** Undefined when the driver is not there any more, for example after a reset. */
  driver: DriverSummary | undefined;
  /** The order the driver is offered or working on. */
  order: Order | undefined;
  /** Simulated time of the last position. */
  seenSimMs: number | null;
  lines: DriverLines;
  retry: () => void;
  onOpenOrder: (orderId: string) => void;
  onClose: () => void;
}

export default function DriverPanel({ driverId, driver, order, seenSimMs, lines, retry, onOpenOrder, onClose }: Props) {
  if (!driver) {
    return (
      <Panel title={`Driver ${driverId}`} onClose={onClose}>
        <p>This driver is no longer there.</p>
      </Panel>
    );
  }
  return (
    <Panel title={`Driver ${driver.id}`} onClose={onClose}>
      <div>
        <p className="driver-full-name">{driver.name}</p>
        <p className="order-status">
          {ACTIVITY_WORDS[driver.activity]}
          {driver.controller === "human" && ", driven from a phone"}
        </p>
      </div>
      <dl className="order-facts">
        <div>
          <dt>Order</dt>
          <dd>
            {order ? (
              <button type="button" className="link-btn" onClick={() => onOpenOrder(order.id)}>
                {orderName(order.id)}
              </button>
            ) : (
              "None"
            )}
          </dd>
        </div>
        <div>
          <dt>Position</dt>
          <dd>{seenSimMs === null ? "–" : `at ${formatSimTime(seenSimMs)} simulated`}</dd>
        </div>
      </dl>
      <LineKey lines={lines} />
      {lines.error && (
        <Notice kind="error" role="alert" action={{ label: "Try again", onPress: retry }}>
          Could not update the lines. {withOrderNames(lines.error)}
        </Notice>
      )}
    </Panel>
  );
}

/** Says which line on the map is which, in words and by solid or dashed, and when there is none. */
function LineKey({ lines: { route, trail, error } }: { lines: DriverLines }) {
  return (
    <ul className="line-key" aria-label="Lines on the map">
      <Line kind="route" name="Current route (solid line)">
        {status(route, error, "Loading route…", "No route now.")}
      </Line>
      <Line kind="trail" name="Last 30 minutes (dashed line)">
        {status(trail, error, "Loading movement…", "No movement in the last 30 minutes.")}
      </Line>
    </ul>
  );
}

function status(line: DriverLines["route"], error: string | null, loading: string, empty: string): string | null {
  if (line === null) return empty;
  if (line === undefined) return error ? "Not loaded." : loading;
  return null;
}

function Line({ kind, name, children }: { kind: "route" | "trail"; name: string; children: ReactNode }) {
  return (
    <li>
      <i className={`swatch swatch-${kind}`} />
      <span>{name}</span>
      {children && <span className="hint">{children}</span>}
    </li>
  );
}
