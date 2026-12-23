import type { Order } from "../contract";
import Notice from "../Notice";
import { ACTIVITY_WORDS } from "./DriverPanel";
import type { DriverSummary } from "./fleet";
import { OrderRow } from "./OrderList";
import Panel from "./Panel";
import type { ZonesState } from "./useZones";
import { viewZone, type OrderStage, type ZoneView } from "./zoneView";

/** A longer list is no help, and every driver can also be clicked on the map. */
const LISTED_DRIVERS = 50;

const STAGES: { stage: OrderStage; label: string }[] = [
  { stage: "needsDriver", label: "Needs a driver" },
  { stage: "assigned", label: "Assigned" },
  { stage: "onWay", label: "On the way" },
  { stage: "delivered", label: "Delivered" },
];

interface Props {
  zoneId: string;
  zones: ZonesState;
  retry: () => void;
  drivers: DriverSummary[];
  orders: Order[];
  simNow: number | null;
  /** No snapshot yet, so no number is known. */
  unknown: boolean;
  delayedBy: ReadonlyMap<string, string>;
  onOpenOrder: (orderId: string) => void;
  onOpenDriver: (driverId: string) => void;
  onClose: () => void;
}

export default function ZonePanel({ zoneId, zones, retry, onClose, ...rest }: Props) {
  const zone = zones.state === "ready" ? zones.zones.features.find(({ properties }) => properties.id === zoneId) : null;
  const name = zone?.properties.name ?? zoneId;
  return (
    <Panel title={name} onClose={onClose}>
      {zones.state === "loading" && <p className="hint">Loading zones…</p>}
      {zones.state === "error" && (
        <Notice kind="error" role="alert" action={{ label: "Try again", onPress: retry }}>
          Zones could not be loaded. {zones.message}
        </Notice>
      )}
      {zones.state === "ready" && !zone && <p>This zone is no longer there.</p>}
      {zones.state === "ready" && zone && rest.unknown && <p className="hint">Waiting for driver positions…</p>}
      {zones.state === "ready" && zone && !rest.unknown && (
        <ZoneBody name={name} view={viewZone(zoneId, zones.zones, rest.drivers, rest.orders, rest.simNow)} {...rest} />
      )}
    </Panel>
  );
}

interface BodyProps extends Pick<Props, "delayedBy" | "onOpenOrder" | "onOpenDriver"> {
  name: string;
  view: ZoneView;
}

function ZoneBody({ name, view, delayedBy, onOpenOrder, onOpenDriver }: BodyProps) {
  return (
    <>
      <StateTables view={view} />
      <section className="zone-list">
        <h3>Open orders</h3>
        {view.openOrders.length === 0 ? (
          <p className="hint">No open orders in {name}.</p>
        ) : (
          <ul aria-label="Open orders">
            {view.openOrders.map(({ row, group }) => (
              <li key={row.order.id}>
                <OrderRow
                  row={row}
                  group={group}
                  selected={false}
                  incidentId={delayedBy.get(row.order.id)}
                  onOpen={onOpenOrder}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <ZoneDrivers name={name} members={view.members} onOpen={onOpenDriver} />
    </>
  );
}

function StateTables({ view: { drivers, orders } }: { view: ZoneView }) {
  return (
    <>
      <table aria-label="Drivers by state">
        <thead>
          <tr>
            <th scope="col">Drivers</th>
            <th scope="col">Now</th>
          </tr>
        </thead>
        <tbody>
          {(["free", "offered", "busy", "offline"] as const).map((activity) => (
            <tr key={activity}>
              <th scope="row">{ACTIVITY_WORDS[activity]}</th>
              <td className={drivers[activity] === 0 ? "zero" : undefined}>{drivers[activity]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table aria-label="Orders by status">
        <thead>
          <tr>
            <th scope="col">Orders</th>
            <th scope="col">Now</th>
            <th scope="col">Will be late</th>
          </tr>
        </thead>
        <tbody>
          {STAGES.map(({ stage, label }) => (
            <tr key={stage}>
              <th scope="row">{label}</th>
              <td className={orders[stage].count === 0 ? "zero" : undefined}>{orders[stage].count}</td>
              {/* A delivered order can no longer be "will be late". */}
              <td className={orders[stage].late === 0 ? "zero" : undefined}>
                {stage === "delivered" ? "" : orders[stage].late}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Orders count in the zone they are delivered to.</p>
    </>
  );
}

interface DriversProps {
  name: string;
  members: DriverSummary[];
  onOpen: (driverId: string) => void;
}

function ZoneDrivers({ name, members, onOpen }: DriversProps) {
  const unlisted = members.length - LISTED_DRIVERS;
  return (
    <section className="zone-list">
      <h3>Drivers</h3>
      {members.length === 0 ? (
        <p className="hint">No drivers in {name}.</p>
      ) : (
        <ul aria-label="Drivers in this zone">
          {members.slice(0, LISTED_DRIVERS).map(({ id, name: driverName, activity }) => (
            <li key={id}>
              <button type="button" className="driver-row" onClick={() => onOpen(id)}>
                <span className="order-id">{id}</span>
                <span className="driver-name">{driverName}</span>
                <span>{ACTIVITY_WORDS[activity]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unlisted > 0 && <p className="hint">And {unlisted} more. Click a driver on the map to open one.</p>}
    </section>
  );
}
