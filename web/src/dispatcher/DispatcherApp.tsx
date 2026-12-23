import { lazy, Suspense, type ComponentProps } from "react";
import Notice from "../Notice";
import type { ConnectionStatus } from "./dispatchSocket";
import "./dispatcher.css";
import type { FleetCounts } from "./fleet";
import LatencyMeter from "./LatencyMeter";
import { formatSimDate, formatSimTime } from "./simClock";
import { useDispatchFeed, type FeedView } from "./useDispatchFeed";
import { useZones } from "./useZones";
import type { FreeByZone } from "./zoneBoards";
import { countByZone, type ZoneCounts } from "./zoneCounts";
import ZoneTable from "./ZoneTable";

// Loaded on its own so the driver's phone page does not download the map library.
const MapCanvas = lazy(() => import("./MapCanvas"));

const CONNECTION_TEXT: Record<ConnectionStatus, string> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
};

export default function DispatcherApp() {
  const { fleet, view } = useDispatchFeed();
  const { zones, retry } = useZones(view.status === "live");
  const zoneCounts = zones.state === "ready" ? countByZone(view.drivers, zones.zones) : null;
  const notice = mapNotice(view);

  return (
    <div className="dispatcher">
      <header>
        <h1>Fleet Dispatch Console</h1>
        <FleetSentence counts={view.counts} unknown={!view.hasSnapshot} />
        <Clock clock={view.clock} />
        <p className={`connection ${view.status}`} role="status" aria-label="Connection">
          <i className={view.status === "live" ? "road-line" : "road-line road-line-broken"} />
          {CONNECTION_TEXT[view.status]}
        </p>
      </header>
      <aside>
        <ZoneTable
          zones={zones}
          retry={retry}
          zoneCounts={zoneCounts}
          allDrivers={view.counts}
          unknown={!view.hasSnapshot}
        />
        <LatencyMeter latency={view.latency} />
      </aside>
      <main>
        <Suspense fallback={<p className="map-message">Loading the map…</p>}>
          <MapCanvas
            fleet={fleet}
            zones={zones.state === "ready" ? zones.zones : null}
            freeByZone={view.hasSnapshot ? freeByZone(zoneCounts) : null}
          />
        </Suspense>
        {notice && (
          <div className="notice-top">
            <Notice {...notice} />
          </div>
        )}
      </main>
    </div>
  );
}

function FleetSentence({ counts, unknown }: { counts: FleetCounts; unknown: boolean }) {
  const shown = (count: number) => (unknown ? "–" : count);
  return (
    <p className="sentence">
      <span className="figure">
        {shown(counts.online)} <small>of {shown(counts.total)} drivers online</small>
      </span>
      . {shown(counts.free)} free.
    </p>
  );
}

function Clock({ clock }: { clock: FeedView["clock"] }) {
  if (!clock) return <p className="clock">Simulated time not known yet</p>;
  return (
    <p className="clock">
      Simulated time <time>{formatSimTime(clock.simMs)}</time> {formatSimDate(clock.simMs)}
      <span>{clockState(clock)}</span>
    </p>
  );
}

function clockState({ paused, stopped, speed }: NonNullable<FeedView["clock"]>): string {
  if (paused) return "Paused";
  return stopped ? "Stopped" : `${speed}× speed`;
}

function freeByZone(zoneCounts: ZoneCounts | null): FreeByZone {
  return zoneCounts && new Map(zoneCounts.zones.map(({ id, counts }) => [id, counts.free]));
}

/** One message over the map at a time, the most important first. */
function mapNotice({ status, hasSnapshot, counts, serverError }: FeedView): ComponentProps<typeof Notice> | null {
  const error = (children: string) => ({ kind: "error", role: "status", children }) as const;
  const info = (children: string) => ({ kind: "info", role: "status", children }) as const;
  if (status === "reconnecting") {
    return hasSnapshot
      ? error("Connection to the server lost. Drivers are shown where they were last seen. Reconnecting…")
      : error("The server is not answering. Trying again…");
  }
  if (serverError) return error(`The server reported a problem: ${serverError}`);
  if (!hasSnapshot) return info("Waiting for driver positions…");
  if (counts.total === 0) return info("No drivers yet. Start the simulator to add them.");
  if (counts.online === 0) return info("Every driver is offline. Check that the simulator is running.");
  return null;
}
