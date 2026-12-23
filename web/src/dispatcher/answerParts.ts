import type { CopilotAnswer } from "../contract";

export interface AnswerPart {
  text: string;
  /** Set when this piece is an ID that opens something. */
  opens?: "driver" | "order";
}

/** CONTRACTS.md §0: driver and order IDs. The group keeps the IDs when splitting. */
const ID = /\b(D\d{4,5}|O\d{5})\b/;

/**
 * The answer is untrusted text. An ID becomes a link only when the reply lists it and this page knows it,
 * so a made-up ID stays plain text.
 */
export function answerParts(
  { answer, ids }: Pick<CopilotAnswer, "answer" | "ids">,
  knownDrivers: ReadonlySet<string>,
  knownOrders: ReadonlySet<string>,
): AnswerPart[] {
  return answer.split(ID).map((text) => {
    if (ids.drivers.includes(text) && knownDrivers.has(text)) return { text, opens: "driver" };
    if (ids.orders.includes(text) && knownOrders.has(text)) return { text, opens: "order" };
    return { text };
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
      return `details of ${text("order_id") ?? "an order"}`;
    case "list_zones":
      return "zone names";
    default:
      return name;
  }
}
