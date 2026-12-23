import { lazy, Suspense, useEffect, useMemo, useState, type ComponentProps } from "react";
import type { LatLng, Order } from "../contract";
import Notice from "../Notice";
import type { ConnectionStatus } from "./dispatchSocket";
import CreateOrderPanel from "./CreateOrderPanel";
import DriverPanel from "./DriverPanel";
import "./dispatcher.css";
import type { FleetCounts } from "./fleet";
import type { Pin } from "./fleetMap";
import LatencyMeter from "./LatencyMeter";
import OrderList from "./OrderList";
import { groupOrders, headerSentence } from "./orderLists";
import "./orders.css";
import OrderPanel from "./OrderPanel";
import { parsePoint, type Draft } from "./orderForm";
import { formatSimDate, formatSimTime } from "./simClock";
import { clickAction, type Selection } from "./selection";
import { useCreateForm } from "./useCreateForm";
import { useDispatchFeed, type FeedView } from "./useDispatchFeed";
import { useDriverLines } from "./useDriverLines";
import { useZones } from "./useZones";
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
  const { fleet, view, addOrder } = useDispatchFeed();
  const [selection, setSelection] = useState<Selection>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const form = useCreateForm();
  const simNow = view.clock?.simMs ?? null;
  const groups = groupOrders(view.orders, simNow);
  const selected = selection?.kind === "order" ? view.orders.find(({ id }) => id === selection.id) : undefined;
  const pins = usePins(selection, form.draft, selected);
  const { zones, retry } = useZones(view.status === "live");
  const zoneCounts = zones.state === "ready" ? countByZone(view.drivers, zones.zones) : null;
  const notice = mapNotice(view);
  const open = useOpenDriver(selection, view);

  const show = (next: Selection) => {
    setSelection(next);
    setChosen(null);
    form.reset();
  };
  const openOrder = (id: string) => show({ kind: "order", id });
  const openDriver = (id: string) => show({ kind: "driver", id });
  const onMapClick = (at: LatLng, driverId: string | null, zoneId: string | null) => {
    const context = { picking: form.picking !== null, selection, orderStatus: selected?.status };
    const action = clickAction(context, driverId, zoneId);
    if (action?.type === "place") form.place(at);
    else if (action?.type === "choose") setChosen(action.driverId);
    else if (action?.type === "open") show(action.next);
  };
  useEscape(selection !== null, () => (form.picking ? form.setPicking(null) : show(null)));

  return (
    <div className="dispatcher">
      <header>
        <h1>Fleet Dispatch Console</h1>
        <p className="sentence">{view.hasSnapshot ? headerSentence(groups) : "–"}</p>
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
        <LatencyMeter latency={view.latency} />
        <OnlineDrivers counts={view.counts} unknown={!view.hasSnapshot} />
      </aside>
      <main className={mainClass(selection !== null, form.picking !== null)}>
        <Suspense fallback={<p className="map-message">Loading the map…</p>}>
          <MapCanvas
            fleet={fleet}
            zones={zones.state === "ready" ? zones.zones : null}
            freeByZone={view.hasSnapshot ? freeByZone(zoneCounts) : null}
            pins={pins}
            selectedDriverId={open.id ?? selected?.driver_id ?? (selected ? chosen : null)}
            lines={open.lines}
            onClick={onMapClick}
          />
        </Suspense>
        {notice && (
          <div className="notice-top">
            <Notice {...notice} />
          </div>
        )}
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
            onOpenDriver={openDriver}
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
            onOpenOrder={openOrder}
            onOpenDriver={openDriver}
            onClose={() => show(null)}
          />
        )}
      </main>
    </div>
  );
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
