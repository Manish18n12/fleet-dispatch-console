import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Order } from "../contract";
import { orderName } from "../orderName";
import { AlertMark } from "../Shape";
import { assignOrder, cancelOrder, explain, type Result } from "./orderApi";
import { formatDistance, freeDrivers, isLate, minutesOver, type Candidate } from "./orderLists";
import type { DriverSummary } from "./fleet";
import Panel from "./Panel";
import Suggestions from "./Suggestions";
import { formatSimClock } from "./simClock";
import { useRequest } from "./useRequest";

/** A longer list is no help, and every driver can also be clicked on the map. */
const LISTED_DRIVERS = 20;

interface Props {
  /** Undefined when the order is not there any more, for example after a reset. */
  order: Order | undefined;
  drivers: DriverSummary[];
  simNow: number | null;
  nowMs: number;
  /** The driver picked in the list or on the map. */
  chosen: string | null;
  onChoose: (driverId: string | null) => void;
  /** The incident that delayed this order. */
  incidentId: string | undefined;
  /** A suggested driver to ring on the map, or null. */
  onPoint: (driverId: string | null) => void;
  onOpenDriver: (driverId: string) => void;
  onOpenIncident: (incidentId: string) => void;
  onClose: () => void;
}

type Action = "assign" | "cancel" | { suggested: string };

export default function OrderPanel({ order, drivers, simNow, nowMs, chosen, onChoose, onClose, ...links }: Props) {
  const { incidentId, onPoint, onOpenDriver, onOpenIncident } = links;
  const [refusal, setRefusal] = useState<string | null>(null);
  const [action, setAction] = useState<Action>("assign");
  const { working, run } = useRequest();
  // The ring goes away with the list, also when the line under the pointer is removed.
  const open = order?.status === "created";
  useEffect(() => () => onPoint(null), [open, onPoint]);

  async function send(kind: Action, call: () => Promise<Result<unknown>>) {
    setAction(kind);
    setRefusal(null);
    const result = await run(call);
    if (!result || result.ok) return;
    setRefusal(explain(result.failure));
    onChoose(null);
  }

  if (!order) {
    return (
      <Panel title="Order" onClose={onClose}>
        <p>This order is no longer there.</p>
      </Panel>
    );
  }

  return (
    <Panel title={orderName(order.id)} onClose={onClose}>
      <p className="order-status">{statusWords(order)}</p>
      <Countdown order={order} nowMs={nowMs} />
      {refusal && <Refusal words={refusal} />}
      {open && (
        <>
          <Suggestions
            orderId={order.id}
            drivers={drivers}
            busy={working}
            assigning={working && typeof action === "object" ? action.suggested : null}
            onPoint={onPoint}
            onAssign={(driverId, source) =>
              void send({ suggested: driverId }, () => assignOrder(order.id, driverId, source))
            }
          />
          <Assign
            candidates={freeDrivers(drivers, order.pickup)}
            chosen={chosen}
            busy={working ? action : null}
            onChoose={(driverId) => {
              if (driverId) setRefusal(null);
              onChoose(driverId);
            }}
            onAssign={(driverId) => void send("assign", () => assignOrder(order.id, driverId))}
          />
        </>
      )}
      <Facts
        order={order}
        drivers={drivers}
        simNow={simNow}
        incidentId={incidentId}
        onOpenDriver={onOpenDriver}
        onOpenIncident={onOpenIncident}
      />
      {open && (
        <button
          type="button"
          className="btn btn-outlined"
          disabled={working}
          onClick={() => void send("cancel", () => cancelOrder(order.id))}
        >
          {working && action === "cancel" ? "Cancelling order…" : "Cancel order"}
        </button>
      )}
    </Panel>
  );
}

/** Scrolls into view, because the button that was refused may be far down the panel. */
function Refusal({ words }: { words: string }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    line.current?.scrollIntoView?.({ block: "nearest" });
  }, [words]);
  return (
    <p ref={line} className="problem" role="alert">
      <AlertMark />
      {words}
    </p>
  );
}

function statusWords({ status, driver_id, offer, delivered_sim }: Order): string {
  switch (status) {
    case "created":
      return "Needs a driver";
    case "assigned":
      return offer ? `Offered to ${driver_id}` : `${driver_id} is going to the pickup`;
    case "picked_up":
      return `${driver_id} is going to the drop-off`;
    case "delivered":
      return delivered_sim ? `Delivered at ${formatSimClock(Date.parse(delivered_sim))}` : "Delivered";
    case "cancelled":
      return "Cancelled";
  }
}

/** The 30 seconds to answer are real seconds, not simulated ones (CONTRACTS.md §0). */
function Countdown({ order: { status, offer }, nowMs }: { order: Order; nowMs: number }) {
  if (status !== "assigned" || !offer) return null;
  const seconds = Math.ceil((Date.parse(offer.expires_at) - nowMs) / 1000);
  return <p>{seconds > 0 ? `${seconds} s left to answer` : "Time is up. Waiting for the server…"}</p>;
}

type FactsProps = Pick<Props, "drivers" | "simNow" | "incidentId" | "onOpenDriver" | "onOpenIncident"> & {
  order: Order;
};

function Facts({ order, drivers, simNow, incidentId, onOpenDriver, onOpenIncident }: FactsProps) {
  const driver = drivers.find(({ id }) => id === order.driver_id);
  return (
    <dl className="order-facts">
      <Fact label="Pickup">{order.pickup_label}</Fact>
      <Fact label="Drop-off">{order.dropoff_label}</Fact>
      <Fact label="Driver">
        {order.driver_id ? (
          <>
            <button type="button" className="link-btn" onClick={() => onOpenDriver(order.driver_id!)}>
              {order.driver_id}
            </button>{" "}
            {driver?.name}
          </>
        ) : (
          "None yet"
        )}
      </Fact>
      <Fact label="Deliver by">{formatSimClock(Date.parse(order.deadline))}</Fact>
      <Fact label="Expected">{order.eta ? formatSimClock(Date.parse(order.eta)) : "–"}</Fact>
      {order.delay_min > 0 && <Fact label="Delay">{`${Math.round(order.delay_min)} min`}</Fact>}
      {incidentId && order.delay_min > 0 && (
        <Fact label="Incident">
          <button type="button" className="link-btn" onClick={() => onOpenIncident(incidentId)}>
            {incidentId}
          </button>
        </Fact>
      )}
      {order.status === "delivered" && <Fact label="On time">{punctuality(order)}</Fact>}
      {isLate(order, simNow) && <Fact label="Late">{lateness(order, simNow)}</Fact>}
    </dl>
  );
}

function lateness({ eta, deadline, status }: Order, simNow: number | null): string {
  if (simNow === null) return "Past the deadline";
  const over = Math.max(eta ? Date.parse(eta) : simNow, simNow) - Date.parse(deadline);
  return status === "created" ? `${minutesOver(over)} min past the deadline` : `Will be ${minutesOver(over)} min late`;
}

function punctuality({ delivered_sim, deadline }: Order): string {
  if (!delivered_sim) return "–";
  const over = Date.parse(delivered_sim) - Date.parse(deadline);
  return over <= 0 ? "Yes" : `No, ${minutesOver(over)} min late`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

interface AssignProps {
  candidates: Candidate[];
  chosen: string | null;
  busy: Action | null;
  onChoose: (driverId: string | null) => void;
  onAssign: (driverId: string) => void;
}

/** The full list stays closed until it is asked for, or a free driver is clicked on the map. */
function Assign({ candidates, chosen, busy, onChoose, onAssign }: AssignProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const section = useRef<HTMLDivElement>(null);
  const clickedHere = useRef<string | null>(null);
  if (chosen !== null && !open) setOpen(true);
  // The list opens far down the panel, so bring it into view; the same for a driver picked on the map.
  const reveal = () => section.current?.scrollIntoView?.({ block: "start" });
  useEffect(() => {
    if (open) reveal();
  }, [open]);
  useEffect(() => {
    if (chosen !== null && chosen !== clickedHere.current) reveal();
    clickedHere.current = null;
  }, [chosen]);

  const toggle = () => {
    setOpen(!open);
    // A closed list must not keep a choice nobody can see, and the next map click must open it again.
    if (open) onChoose(null);
  };
  const pick = (driverId: string) => {
    clickedHere.current = driverId;
    onChoose(driverId);
  };
  const picked = candidates.find(({ id }) => id === chosen);
  const listed = candidates.slice(0, LISTED_DRIVERS);
  if (picked && !listed.includes(picked)) listed.push(picked);
  const unlisted = candidates.length - listed.length;
  return (
    <div className="assign" ref={section}>
      <button type="button" className="btn btn-outlined" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
        Choose another driver
      </button>
      <div id={bodyId} className="assign-body" hidden={!open}>
        {candidates.length === 0 ? (
          <p className="hint">No free driver is online.</p>
        ) : (
          <p className="hint">Nearest to the pickup first, in a straight line. You can also click a free driver on the map.</p>
        )}
        {chosen && !picked && <p className="hint">{chosen} is not free and online, so it cannot take this order.</p>}
        <button
          type="button"
          className="btn btn-main assign-go"
          disabled={!picked || busy !== null}
          onClick={() => picked && onAssign(picked.id)}
        >
          {busy === "assign" ? "Assigning…" : picked ? `Assign to ${picked.id}` : "Assign"}
        </button>
        <ul aria-label="Free drivers">
          {listed.map(({ id, name, controller, distanceM }) => (
            <li key={id}>
              <button type="button" className="driver-row" aria-pressed={id === chosen} onClick={() => pick(id)}>
                <span className="order-id">{id}</span>
                <span className="driver-name">
                  {name}
                  {controller === "human" && ", on a phone"}
                </span>
                <span>{distanceM === null ? "–" : formatDistance(distanceM)}</span>
              </button>
            </li>
          ))}
        </ul>
        {unlisted > 0 && <p className="hint">And {unlisted} more, further away.</p>}
      </div>
    </div>
  );
}
