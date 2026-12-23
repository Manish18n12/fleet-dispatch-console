import type { Incident, Order } from "../contract";
import { orderName } from "../orderName";
import type { DriverSummary } from "./fleet";
import { INCIDENT_WORDS } from "./incidentStore";
import Panel from "./Panel";
import { formatSimClock } from "./simClock";

interface ListProps {
  incidents: Incident[];
  /** No snapshot yet, so the incidents are not known. */
  unknown: boolean;
  onOpen: (incidentId: string) => void;
  onClose: () => void;
}

export function IncidentList({ incidents, unknown, onOpen, onClose }: ListProps) {
  return (
    <Panel title="Incidents" onClose={onClose}>
      {unknown && <p className="hint">Waiting for incidents…</p>}
      {!unknown && incidents.length === 0 && <p className="hint">No incidents reported.</p>}
      {!unknown && incidents.length > 0 && (
        <ul className="incident-list" aria-label="Incidents, newest first">
          {incidents.map((incident) => (
            <li key={incident.id}>
              <button type="button" className="incident-row" onClick={() => onOpen(incident.id)}>
                <span className="order-id">{incident.id}</span>
                <span>{INCIDENT_WORDS[incident.type] ?? incident.type}</span>
                <span className="order-fact">+{incident.expected_delay_min} min</span>
                <span className="order-place">
                  {formatSimClock(Date.parse(incident.sim_ts))} · {incident.driver_id}
                  {incident.location_text && ` · ${incident.location_text}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

interface DetailProps {
  incidentId: string;
  /** Undefined when the incident is not there any more, for example after a reset. */
  incident: Incident | undefined;
  orders: Order[];
  drivers: DriverSummary[];
  onOpenOrder: (orderId: string) => void;
  onOpenDriver: (driverId: string) => void;
  onBack: () => void;
  onClose: () => void;
}

export function IncidentDetail({ incidentId, incident, onBack, onClose, ...rest }: DetailProps) {
  return (
    <Panel title={`Incident ${incidentId}`} onClose={onClose}>
      {incident ? <IncidentBody incident={incident} {...rest} /> : <p>This incident is no longer there.</p>}
      <button type="button" className="btn btn-outlined" onClick={onBack}>
        All incidents
      </button>
    </Panel>
  );
}

type BodyProps = Pick<DetailProps, "orders" | "drivers" | "onOpenOrder" | "onOpenDriver"> & { incident: Incident };

function IncidentBody({ incident, orders, drivers, onOpenOrder, onOpenDriver }: BodyProps) {
  const driver = drivers.find(({ id }) => id === incident.driver_id);
  return (
    <>
      <p className="order-status">{INCIDENT_WORDS[incident.type] ?? incident.type}</p>
      <dl className="order-facts">
        <div>
          <dt>Place</dt>
          <dd>{incident.location_text ?? "Not said"}</dd>
        </div>
        <div>
          <dt>Delay</dt>
          <dd>{incident.expected_delay_min} min expected</dd>
        </div>
        <div>
          <dt>Driver</dt>
          <dd>
            {driver ? (
              <button type="button" className="link-btn" onClick={() => onOpenDriver(driver.id)}>
                {driver.id}
              </button>
            ) : (
              incident.driver_id
            )}{" "}
            {driver?.name}
          </dd>
        </div>
        <div>
          <dt>Reported</dt>
          <dd>{formatSimClock(Date.parse(incident.sim_ts))} simulated</dd>
        </div>
        <div>
          <dt>Read by</dt>
          <dd>{incident.source === "llm" ? "AI" : "Keyword rule, the AI was not available"}</dd>
        </div>
      </dl>
      <section>
        <h3>The driver's note</h3>
        <blockquote>“{incident.raw_text}”</blockquote>
      </section>
      <section>
        <h3>Affected orders</h3>
        {incident.affected_order_ids.length === 0 ? (
          <p className="hint">No open order is delayed by this.</p>
        ) : (
          <ul className="affected" aria-label="Affected orders">
            {incident.affected_order_ids.map((id) => (
              <AffectedOrder
                key={id}
                id={id}
                order={orders.find((order) => order.id === id)}
                delayMin={incident.expected_delay_min}
                onOpen={onOpenOrder}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

interface AffectedProps {
  id: string;
  order: Order | undefined;
  delayMin: number;
  onOpen: (orderId: string) => void;
}

function AffectedOrder({ id, order, delayMin, onOpen }: AffectedProps) {
  return (
    <li>
      {order ? (
        <button type="button" className="link-btn" onClick={() => onOpen(id)}>
          {orderName(id)}
        </button>
      ) : (
        <span>{orderName(id)}</span>
      )}
      <span>{expected(order)}</span>
      <span className="order-fact">+{delayMin} min</span>
    </li>
  );
}

function expected(order: Order | undefined): string {
  if (!order) return "No longer listed";
  if (order.status === "delivered") return "Delivered";
  if (order.status === "cancelled") return "Cancelled";
  return order.eta ? `Expected ${formatSimClock(Date.parse(order.eta))}` : "No ETA";
}
