import { lazy, Suspense } from "react";
import type { ConnectionStatus } from "./dispatchSocket";
import "./dispatcher.css";
import { formatSimDate, formatSimTime } from "./simClock";
import { DriverLegend, LatencyMeter } from "./StatusPanel";
import { useDispatchFeed, type FeedView } from "./useDispatchFeed";
import { useZones, type ZonesState } from "./useZones";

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
  const notice = noticeText(view);

  return (
    <div className="dispatcher">
      <header>
        <h1>Fleet Dispatch Console</h1>
        <Clock clock={view.clock} />
        <p className={`connection ${view.status}`} role="status" aria-label="Connection">
          {CONNECTION_TEXT[view.status]}
        </p>
      </header>
      <aside>
        <DriverLegend counts={view.counts} loading={!view.hasSnapshot} />
        <LatencyMeter latency={view.latency} />
        <ZonesPanel zones={zones} retry={retry} />
      </aside>
      <main>
        <Suspense fallback={<p className="map-message">Loading the map…</p>}>
          <MapCanvas fleet={fleet} zones={zones.state === "ready" ? zones.zones : null} />
        </Suspense>
        {notice && (
          <p className="notice notice-top" role="status">
            {notice}
          </p>
        )}
      </main>
    </div>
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

function ZonesPanel({ zones, retry }: { zones: ZonesState; retry: () => void }) {
  return (
    <section aria-label="Zones">
      <h2>Zones</h2>
      {zones.state === "loading" && <p className="hint">Loading zones…</p>}
      {zones.state === "error" && (
        <div role="alert">
          <p>Zones could not be loaded. {zones.message}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </div>
      )}
      {zones.state === "ready" && <p className="hint">{zoneNames(zones.zones.features)}</p>}
    </section>
  );
}

function zoneNames(zones: { properties: { name: string } }[]): string {
  if (zones.length === 0) return "No zones are set up in the database.";
  return zones.map((zone) => zone.properties.name).join(", ");
}

/** One message over the map at a time, the most important first. */
function noticeText({ status, hasSnapshot, counts, serverError }: FeedView): string | null {
  if (status === "reconnecting") {
    return hasSnapshot
      ? "Connection to the server lost. Drivers are shown where they were last seen. Reconnecting…"
      : "The server is not answering. Trying again…";
  }
  if (serverError) return `The server reported a problem: ${serverError}`;
  if (!hasSnapshot) return "Waiting for driver positions…";
  if (counts.total === 0) return "No drivers yet. Start the simulator to add them.";
  if (counts.online === 0) return "Every driver is offline. Check that the simulator is running.";
  return null;
}
