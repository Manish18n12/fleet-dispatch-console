import { lazy, Suspense, useEffect, useMemo, useState, type ComponentProps, type CSSProperties } from "react";
import type { Incident, LatLng, Order } from "../contract";
import Notice from "../Notice";
import { withOrderNames } from "../orderName";
import type { ConnectionStatus } from "./dispatchSocket";
import CreateOrderPanel from "./CreateOrderPanel";
import DriverPanel from "./DriverPanel";
import "./ai.css";
import CopilotPanel from "./CopilotPanel";
import "./dispatcher.css";
import type { FleetCounts } from "./fleet";
import type { Pin } from "./fleetMap";
import { IncidentDetail, IncidentList } from "./IncidentPanels";
import { INCIDENT_WORDS } from "./incidentStore";
import LatencyMeter from "./LatencyMeter";
import { coveredEdges } from "./mapFrame";
import OrderList from "./OrderList";
import { groupOrders, headerSentence } from "./orderLists";
import "./orders.css";
import OrderPanel from "./OrderPanel";
import { parsePoint, type Draft } from "./orderForm";
import { formatSimDate, formatSimTime } from "./simClock";
import { clickAction, type Selection } from "./selection";
import { useCopilot } from "./useCopilot";
import { useCreateForm } from "./useCreateForm";
import { useDispatchFeed, type FeedView } from "./useDispatchFeed";
import { useDriverLines } from "./useDriverLines";
import { useZones, type ZonesState } from "./useZones";
import type { FreeByZone } from "./zoneBoards";
import { countByZone, type ZoneCounts } from "./zoneCounts";
import ZonePanel from "./ZonePanel";
import ZoneTable from "./ZoneTable";

// Loaded on its own so the driver's phone page does not download the map library.
const MapCanvas = lazy(() => import("./MapCanvas"));

const CONNECTION_TEXT: Record<ConnectionStatus, string> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
};

export default function DispatcherApp() {
  const { fleet, view, addOrder, seeIncidents } = useDispatchFeed();
  const [selection, setSelection] = useState<Selection>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const form = useCreateForm();
  const copilot = useCopilot();
  /** The suggested driver under the pointer or focus. */
  const [pointed, setPointed] = useState<string | null>(null);
  const simNow = view.clock?.simMs ?? null;
  const groups = groupOrders(view.orders, simNow);
  const selected = selection?.kind === "order" ? view.orders.find(({ id }) => id === selection.id) : undefined;
  const pins = usePins(selection, form.draft, selected);
  const { zones, retry } = useZones(view.status === "live");
  const zoneCounts = zones.state === "ready" ? countByZone(view.drivers, zones.zones) : null;
  const open = useOpenDriver(selection, view);

  const show = (next: Selection) => {
    setSelection(next);
    setChosen(null);
    form.reset();
  };
  const openOrder = (id: string) => show({ kind: "order", id });
  const openDriver = (id: string) => show({ kind: "driver", id });
  const openIncident = (id: string) => show({ kind: "incident", id });
  const showIncidents = () => show({ kind: "incidents" });
  const notice = mapNotice(view, openIncident, showIncidents);
  const onMapClick = (at: LatLng, driverId: string | null, zoneId: string | null, incidentId: string | null) => {
    const context = { picking: form.picking !== null, selection, orderStatus: selected?.status };
    const action = clickAction(context, driverId, zoneId, incidentId);
    if (action?.type === "place") form.place(at);
    else if (action?.type === "choose") setChosen(action.driverId);
    else if (action?.type === "open") show(action.next);
  };
  useSeenIncidents(selection, view.unseenIncidents, seeIncidents);
  useEscape(selection !== null, () => (form.picking ? form.setPicking(null) : show(null)));

  return (
    <div className="dispatcher">
      <header>
        <h1>Fleet Dispatch Console</h1>
        <p className="sentence">{view.hasSnapshot ? headerSentence(groups) : "–"}</p>
        <LatencyMeter latency={view.latency} />
        <Clock clock={view.clock} />
        <p className={`connection ${view.status}`} role="status" aria-label="Connection">
          <i className={view.status === "live" ? "road-line" : "road-line road-line-broken"} />
          {CONNECTION_TEXT[view.status]}
        </p>
      </header>
      <aside>
        <OrderList
          groups={groups}
          unknown={!view.hasSnapshot}
          stale={view.status === "reconnecting"}
          selectedId={selected?.id ?? null}
          delayedBy={view.delayedBy}
          onOpen={openOrder}
          onCreate={() => show({ kind: "create" })}
        />
        <ZoneTable
          zones={zones}
          retry={retry}
          zoneCounts={zoneCounts}
          allDrivers={view.counts}
          unknown={!view.hasSnapshot}
          openZoneId={selection?.kind === "zone" ? selection.id : null}
          onOpen={(id) => show({ kind: "zone", id })}
        />
        <OnlineDrivers counts={view.counts} unknown={!view.hasSnapshot} />
      </aside>
      <main className={mainClass(selection !== null, form.picking !== null)} style={coveredStyle(selection !== null)}>
        <nav className="map-tools" aria-label="Copilot and incidents">
          <button
            type="button"
            className="btn btn-outlined"
            aria-pressed={selection?.kind === "copilot"}
            onClick={() => show({ kind: "copilot" })}
          >
            Copilot
          </button>
          <button
            type="button"
            className="btn btn-outlined"
            aria-pressed={selection?.kind === "incidents" || selection?.kind === "incident"}
            onClick={showIncidents}
          >
            Incidents{view.hasSnapshot && ` ${view.incidents.length}`}
          </button>
        </nav>
        <Suspense fallback={<p className="map-message">Loading the map…</p>}>
          <MapCanvas
            fleet={fleet}
            zones={zones.state === "ready" ? zones.zones : null}
            freeByZone={view.hasSnapshot ? freeByZone(zoneCounts) : null}
            pins={pins}
            incidents={view.incidents}
            selectedDriverId={open.id ?? selected?.driver_id ?? (selected ? (pointed ?? chosen) : null)}
            panelOpen={selection !== null}
            lines={open.lines}
            onClick={onMapClick}
          />
        </Suspense>
        {notice && (
          <div className="notice-top">
            <Notice {...notice} />
          </div>
        )}
        {/* One slot for every panel: it slides in when it appears, not when its content is swapped. */}
        {selection && (
          <div className="panel-slot">
          {selection?.kind === "create" && (
            <CreateOrderPanel
              form={form}
              simNow={simNow}
              onCreated={(order) => {
                addOrder(order);
                openOrder(order.id);
              }}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "order" && (
            <OrderPanel
              key={selection.id}
              order={selected}
              drivers={view.drivers}
              simNow={simNow}
              nowMs={view.nowMs}
              chosen={chosen}
              onChoose={setChosen}
              incidentId={view.delayedBy.get(selection.id)}
              onPoint={setPointed}
              onOpenDriver={openDriver}
              onOpenIncident={openIncident}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "driver" && (
            <DriverPanel
              key={selection.id}
              driverId={selection.id}
              driver={open.driver}
              order={open.order}
              seenSimMs={fleet.lastSimMs(selection.id)}
              lines={open.lines}
              retry={open.retry}
              onOpenOrder={openOrder}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "zone" && (
            <ZonePanel
              key={selection.id}
              zoneId={selection.id}
              zones={zones}
              retry={retry}
              drivers={view.drivers}
              orders={view.orders}
              simNow={simNow}
              unknown={!view.hasSnapshot}
              delayedBy={view.delayedBy}
              onOpenOrder={openOrder}
              onOpenDriver={openDriver}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "copilot" && (
            <CopilotPanel
              copilot={copilot}
              drivers={view.drivers}
              orders={view.orders}
              zoneNames={zoneNames(zones)}
              onOpenDriver={openDriver}
              onOpenOrder={openOrder}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "incidents" && (
            <IncidentList
              incidents={view.incidents}
              unknown={!view.hasSnapshot}
              onOpen={openIncident}
              onClose={() => show(null)}
            />
          )}
          {selection?.kind === "incident" && (
            <IncidentDetail
              key={selection.id}
              incidentId={selection.id}
              incident={view.incidents.find(({ id }) => id === selection.id)}
              orders={view.orders}
              drivers={view.drivers}
              onOpenOrder={openOrder}
              onOpenDriver={openDriver}
              onBack={showIncidents}
              onClose={() => show(null)}
            />
          )}
          </div>
        )}
      </main>
    </div>
  );
}

/** An open list or incident has been looked at, also when it arrives while open. */
function useSeenIncidents(selection: Selection, unseen: Incident[], see: (id?: string) => void): void {
  useEffect(() => {
    if (selection?.kind === "incidents" && unseen.length > 0) see();
    if (selection?.kind === "incident") see(selection.id);
  }, [selection, unseen, see]);
}

function zoneNames(zones: ZonesState): ReadonlyMap<string, string> {
  const features = zones.state === "ready" ? zones.zones.features : [];
  return new Map(features.map(({ properties }) => [properties.id, properties.name]));
}

function usePins(selection: Selection, draft: Draft, order: Order | undefined): Pin[] {
  const creating = selection?.kind === "create";
  return useMemo(() => {
    const points = creating
      ? { pickup: parsePoint(draft.pickup), dropoff: parsePoint(draft.dropoff) }
      : { pickup: order?.pickup, dropoff: order?.dropoff };
    const pins: Pin[] = [];
    if (points.pickup) pins.push({ at: points.pickup, label: "Pickup" });
    if (points.dropoff) pins.push({ at: points.dropoff, label: "Drop-off" });
    return pins;
  }, [creating, draft.pickup, draft.dropoff, order]);
}

/** The driver of the open driver panel, with the order and the lines that belong to them. */
function useOpenDriver(selection: Selection, { drivers, orders }: FeedView) {
  const id = selection?.kind === "driver" ? selection.id : null;
  const driver = drivers.find((candidate) => candidate.id === id);
  const order = id
    ? orders.find(({ driver_id, status }) => driver_id === id && (status === "assigned" || status === "picked_up"))
    : undefined;
  // A new status or order means a new route, so the lines are read again at once.
  const changeKey = `${driver?.activity} ${order?.id} ${order?.status}`;
  const { lines, retry } = useDriverLines(driver ? id : null, changeKey);
  return { id, driver, order, lines, retry };
}

function useEscape(active: boolean, onEscape: () => void): void {
  useEffect(() => {
    if (!active) return;
    const listen = (event: KeyboardEvent) => event.key === "Escape" && onEscape();
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  });
}

function mainClass(panelOpen: boolean, picking: boolean): string {
  return [panelOpen && "with-panel", picking && "picking"].filter(Boolean).join(" ");
}

/** The CSS keeps the map's controls and signs out from under the panels with these. */
function coveredStyle(panelOpen: boolean): CSSProperties {
  const { top, right, left } = coveredEdges(panelOpen);
  return { "--covered-top": `${top}px`, "--covered-right": `${right}px`, "--covered-left": `${left}px` } as CSSProperties;
}

function OnlineDrivers({ counts, unknown }: { counts: FleetCounts; unknown: boolean }) {
  const shown = (count: number) => (unknown ? "–" : count);
  return (
    <p className="fleet-line">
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

function incidentNotice(
  unseen: Incident[],
  open: (id: string) => void,
  list: () => void,
): ComponentProps<typeof Notice> | null {
  const [newest] = unseen;
  if (!newest) return null;
  const words = `New incident: ${INCIDENT_WORDS[newest.type] ?? newest.type}, reported by ${newest.driver_id}.`;
  return {
    kind: "info",
    role: "status",
    children: unseen.length === 1 ? words : `${unseen.length} new incidents.`,
    action: { label: "Show", onPress: () => (unseen.length === 1 ? open(newest.id) : list()) },
  };
}

/** One message over the map at a time, the most important first. */
function mapNotice(
  { status, hasSnapshot, counts, serverError, unseenIncidents }: FeedView,
  openIncident: (id: string) => void,
  showIncidents: () => void,
): ComponentProps<typeof Notice> | null {
  const error = (children: string) => ({ kind: "error", role: "status", children }) as const;
  const info = (children: string) => ({ kind: "info", role: "status", children }) as const;
  if (status === "reconnecting") {
    return hasSnapshot
      ? error("Connection to the server lost. Drivers are shown where they were last seen. Reconnecting…")
      : error("The server is not answering. Trying again…");
  }
  if (serverError) return error(`The server reported a problem: ${withOrderNames(serverError)}`);
  if (!hasSnapshot) return info("Waiting for driver positions…");
  const incident = incidentNotice(unseenIncidents, openIncident, showIncidents);
  if (incident) return incident;
  if (counts.total === 0) return info("No drivers yet. Start the simulator to add them.");
  if (counts.online === 0) return info("Every driver is offline. Check that the simulator is running.");
  return null;
}
