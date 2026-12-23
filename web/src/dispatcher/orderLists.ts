import type { LatLng, Order } from "../contract";
import type { DriverSummary } from "./fleet";

const MINUTE_MS = 60_000;
const EARTH_RADIUS_M = 6_371_000;

export const isOpen = ({ status }: Order): boolean =>
  status === "created" || status === "assigned" || status === "picked_up";

/** CONTRACTS.md §2.1 "At risk", against the page's own clock. Without a clock, the server's last word. */
export function isLate(order: Order, simNow: number | null): boolean {
  if (!isOpen(order)) return false;
  if (simNow === null) return order.at_risk;
  return expectedMs(order, simNow) > Date.parse(order.deadline);
}

function expectedMs(order: Order, simNow: number): number {
  return order.eta ? Math.max(Date.parse(order.eta), simNow) : simNow;
}

export type GroupName = "needsDriver" | "late" | "onTime";

export interface Row {
  order: Order;
  /** "due in 20", "12 late", "14 spare". */
  fact: string;
}

export type Groups = Record<GroupName, Row[]>;

interface Ranked extends Row {
  /** Smallest first. */
  rank: number;
}

/** Open orders in three groups: nearest deadline, worst lateness and least spare time come first. */
export function groupOrders(orders: Order[], simNow: number | null): Groups {
  const groups: Record<GroupName, Ranked[]> = { needsDriver: [], late: [], onTime: [] };
  for (const order of orders.filter(isOpen)) {
    const name = groupOf(order, simNow);
    groups[name].push({ order, ...describe(order, name, simNow) });
  }
  const sorted = (rows: Ranked[]) => rows.sort((a, b) => a.rank - b.rank || a.order.id.localeCompare(b.order.id));
  return { needsDriver: sorted(groups.needsDriver), late: sorted(groups.late), onTime: sorted(groups.onTime) };
}

/** An order without a driver stays in its own group even past the deadline, because someone must act. */
function groupOf(order: Order, simNow: number | null): GroupName {
  if (order.status === "created") return "needsDriver";
  return isLate(order, simNow) ? "late" : "onTime";
}

function describe(order: Order, group: GroupName, simNow: number | null): { fact: string; rank: number } {
  const deadline = Date.parse(order.deadline);
  if (simNow === null) return { fact: "–", rank: deadline };
  if (group === "needsDriver") {
    const left = deadline - simNow;
    const fact = left >= 0 ? `due in ${Math.floor(left / MINUTE_MS)}` : `${minutesOver(-left)} past due`;
    return { fact, rank: deadline };
  }
  if (group === "late") {
    const over = expectedMs(order, simNow) - deadline;
    return { fact: `${minutesOver(over)} late`, rank: -over };
  }
  if (!order.eta) return { fact: "No ETA yet", rank: deadline - simNow };
  const spare = deadline - expectedMs(order, simNow);
  return { fact: `${Math.floor(spare / MINUTE_MS)} spare`, rank: spare };
}

/** A started minute counts, so nothing late ever reads "0 late". */
export const minutesOver = (ms: number): number => Math.ceil(ms / MINUTE_MS);

export function headerSentence({ needsDriver, late }: Groups): string {
  if (needsDriver.length === 0 && late.length === 0) return "Every open order has a driver and none is late.";
  const parts: string[] = [];
  if (needsDriver.length > 0) {
    parts.push(needsDriver.length === 1 ? "1 order needs a driver." : `${needsDriver.length} orders need a driver.`);
  }
  if (late.length > 0) parts.push(`${late.length} will be late.`);
  return parts.join(" ");
}

export function distanceM(a: LatLng, b: LatLng): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const x = radians(b.lng - a.lng) * Math.cos(radians((a.lat + b.lat) / 2));
  const y = radians(b.lat - a.lat);
  return Math.hypot(x, y) * EARTH_RADIUS_M;
}

export interface Candidate extends DriverSummary {
  /** Straight line to the pickup, or null when the driver has no position. */
  distanceM: number | null;
}

/** Online free drivers, nearest to the pickup first. */
export function freeDrivers(drivers: DriverSummary[], pickup: LatLng): Candidate[] {
  return drivers
    .filter(({ activity }) => activity === "free")
    .map((driver) => ({ ...driver, distanceM: driver.position && distanceM(driver.position, pickup) }))
    .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || a.id.localeCompare(b.id));
}

export const formatDistance = (metres: number): string =>
  metres < 950 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`;
