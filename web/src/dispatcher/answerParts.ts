import type { CopilotAnswer } from "../contract";
import { orderNameParts, withOrderNames } from "../orderName";

export interface AnswerPart {
  /** What is shown. */
  text: string;
  /** Set when this piece is a link, with the real ID it opens. */
  opens?: { kind: "driver" | "order"; id: string };
}

/** CONTRACTS.md §0. The group keeps the IDs when splitting. */
const DRIVER_ID = /\b(D\d{4,5})\b/;

/**
 * The answer is untrusted text. An ID becomes a link only when the reply lists it and this page knows it,
 * so a made-up ID stays plain text. Orders are shown by name and checked by their real ID.
 */
export function answerParts(
  { answer, ids }: Pick<CopilotAnswer, "answer" | "ids">,
  knownDrivers: ReadonlySet<string>,
  knownOrders: ReadonlySet<string>,
): AnswerPart[] {
  return orderNameParts(answer).flatMap(({ text, orderId }): AnswerPart[] => {
    if (orderId) {
      const listed = ids.orders.includes(orderId) && knownOrders.has(orderId);
      return [listed ? { text, opens: { kind: "order", id: orderId } } : { text }];
    }
    return text.split(DRIVER_ID).map((piece) => {
      const listed = ids.drivers.includes(piece) && knownDrivers.has(piece);
      return listed ? { text: piece, opens: { kind: "driver", id: piece } } : { text: piece };
    });
  });
}

/** What the copilot looked up, in plain words. */
export function toolWords({ name, args }: CopilotAnswer["tool_calls"][number], zoneNames: ReadonlyMap<string, string>): string {
  const text = (key: string) => (typeof args?.[key] === "string" ? (args[key] as string) : null);
  const zone = text("zone_id");
  const inZone = zone ? ` in ${zoneNames.get(zone) ?? zone}` : "";
  switch (name) {
    case "zone_summary":
      return `counts by zone${inZone}`;
    case "drivers_in_zone":
      return `${text("status") ? `${text("status")} drivers` : "drivers"}${inZone}`;
    case "orders_at_risk":
      return `late orders${inZone}`;
    case "driver_details":
      return `details of ${text("driver_id") ?? "a driver"}`;
    case "order_details":
      return withOrderNames(`details of ${text("order_id") ?? "an order"}`);
    case "list_zones":
      return "zone names";
    default:
      return name;
  }
}
