import type { OrderStatus } from "../contract";

/** What the right panel shows. It shows one thing at a time. */
export type Selection =
  | { kind: "create" | "copilot" | "incidents" }
  | { kind: "order" | "driver" | "zone" | "incident"; id: string }
  | null;

export type ClickAction = { type: "place" } | { type: "choose"; driverId: string } | { type: "open"; next: Selection } | null;

export interface ClickContext {
  /** A point of a new order is being picked. */
  picking: boolean;
  selection: Selection;
  /** Status of the open order, if an order is open. */
  orderStatus: OrderStatus | undefined;
}

/** What a click on the map means. A mode that waits for a click wins over opening something. */
export function clickAction(
  { picking, selection, orderStatus }: ClickContext,
  driverId: string | null,
  zoneId: string | null,
  incidentId: string | null = null,
): ClickAction {
  if (picking) return { type: "place" };
  // Opening something else would throw away what was typed into the form.
  if (selection?.kind === "create") return null;
  if (incidentId) return { type: "open", next: { kind: "incident", id: incidentId } };
  if (driverId) {
    if (selection?.kind === "order" && orderStatus === "created") return { type: "choose", driverId };
    return { type: "open", next: { kind: "driver", id: driverId } };
  }
  return zoneId ? { type: "open", next: { kind: "zone", id: zoneId } } : null;
}
