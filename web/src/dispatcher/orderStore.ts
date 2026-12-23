import type { Controller, DriverStatus, EtaUpdate, Order, ReturnedOrder } from "../contract";

/** What an event says about one driver (CONTRACTS.md §5, last column). */
export interface DriverChange {
  id: string;
  status?: DriverStatus;
  controller?: Controller;
}

const DRIVER_STATUS_AFTER: Partial<Record<string, DriverStatus>> = {
  "order.assigned": "offered",
  "order.accepted": "busy",
  "order.rejected": "free",
  "order.offer_expired": "free",
  "order.picked_up": "busy",
  "order.delivered": "free",
};
const ORDER_EVENTS = new Set([...Object.keys(DRIVER_STATUS_AFTER), "order.created", "order.cancelled"]);

/** Orders as the snapshot and the events describe them. Events carry the full new order, so twice is harmless. */
export class OrderStore {
  private orders = new Map<string, Order>();

  replace(orders: Order[]): void {
    this.orders = new Map(orders.map((order) => [order.id, order]));
  }

  /** For the answer to "create": shows the order at once, but never overwrites what an event already said. */
  addIfMissing(order: Order): void {
    if (!this.orders.has(order.id)) this.orders.set(order.id, order);
  }

  all(): Order[] {
    return Array.from(this.orders.values());
  }

  apply(eventType: string, payload: unknown): DriverChange | null {
    if (eventType === "driver.control") {
      const { driver_id, controller } = payload as { driver_id: string; controller: Controller };
      return { id: driver_id, controller };
    }
    if (eventType === "order.eta_updated") {
      this.moveEta(payload as EtaUpdate);
      return null;
    }
    if (!ORDER_EVENTS.has(eventType)) return null;
    return this.takeOrder(eventType, payload as Order | ReturnedOrder);
  }

  private takeOrder(eventType: string, payload: Order | ReturnedOrder): DriverChange | null {
    if (typeof payload?.id !== "string") return null;
    const previousDriver = "previous_driver_id" in payload ? payload.previous_driver_id : null;
    this.orders.set(payload.id, payload);
    const id = previousDriver ?? payload.driver_id;
    const status = DRIVER_STATUS_AFTER[eventType];
    return id && status ? { id, status } : null;
  }

  /** Both values are totals, not steps, so the same event twice changes nothing more. */
  private moveEta({ order_id, new_eta, delay_min }: EtaUpdate): void {
    const order = this.orders.get(order_id);
    if (order) this.orders.set(order_id, { ...order, eta: new_eta, delay_min: delay_min ?? order.delay_min });
  }
}
