import { orderName } from "../orderName";
import { Shape } from "../Shape";
import { STONE_GRID, STONES } from "../shapes";
import type { GroupName, Groups, Row } from "./orderLists";

const GROUPS: { name: GroupName; title: string }[] = [
  { name: "needsDriver", title: "Needs a driver" },
  { name: "late", title: "Will be late" },
  { name: "onTime", title: "On time" },
];

interface Props {
  groups: Groups;
  /** No snapshot yet, so the orders are not known. */
  unknown: boolean;
  /** The connection is down, so the list may be old. */
  stale: boolean;
  selectedId: string | null;
  /** Order ID to the incident that delayed it. */
  delayedBy: ReadonlyMap<string, string>;
  onOpen: (orderId: string) => void;
  onCreate: () => void;
}

export default function OrderList({ groups, unknown, stale, selectedId, delayedBy, onOpen, onCreate }: Props) {
  const empty = GROUPS.every(({ name }) => groups[name].length === 0);
  return (
    <section className="orders" aria-labelledby="orders-title">
      <div className="orders-head">
        <h2 id="orders-title">Orders</h2>
        <button type="button" className="btn btn-main" data-create-order onClick={onCreate}>
          Create order
        </button>
      </div>
      {stale && !unknown && <p className="hint">Connection lost. This list may be out of date.</p>}
      <div className="order-scroll">
        {unknown && <p className="hint">Waiting for orders…</p>}
        {!unknown && empty && <p className="hint">No open orders. Create one, or start a scenario.</p>}
        {!unknown &&
          !empty &&
          GROUPS.map(({ name, title }) => (
            <div key={name} className="order-group">
              <h3>
                {title} <span>{groups[name].length}</span>
              </h3>
              <ul aria-label={title}>
                {groups[name].map((row) => (
                  <li key={row.order.id}>
                    <OrderRow
                      row={row}
                      group={name}
                      selected={row.order.id === selectedId}
                      incidentId={delayedBy.get(row.order.id)}
                      onOpen={onOpen}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </div>
    </section>
  );
}

interface RowProps {
  row: Row;
  group: GroupName;
  selected: boolean;
  incidentId?: string;
  onOpen: (orderId: string) => void;
}

export function OrderRow({ row: { order, fact }, group, selected, incidentId, onOpen }: RowProps) {
  return (
    <button type="button" className="order-row" aria-current={selected || undefined} onClick={() => onOpen(order.id)}>
      <span className="order-stone">
        {group !== "onTime" && <Shape parts={STONES[group]} size={24} grid={STONE_GRID} />}
      </span>
      <span className="order-id">{orderName(order.id)}</span>
      <span>{order.driver_id}</span>
      <span className="order-fact">{fact}</span>
      <span className="order-place">
        {incidentId && order.delay_min > 0 && `Delayed by ${incidentId} · `}
        {order.dropoff_label}
      </span>
    </button>
  );
}
