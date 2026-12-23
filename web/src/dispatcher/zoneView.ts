import type { Order, ZoneCollection } from "../contract";
import type { DriverActivity, DriverSummary } from "./fleet";
import { groupOrders, isLate, type GroupName, type Row } from "./orderLists";
import { zoneOf, type ActivityCounts } from "./zoneCounts";

export type OrderStage = "needsDriver" | "assigned" | "onWay" | "delivered";

export interface StageCount {
  count: number;
  late: number;
}

export interface ZoneOrder {
  row: Row;
  group: GroupName;
}

export interface ZoneView {
  drivers: ActivityCounts;
  /** Free first, then offered, busy and offline. */
  members: DriverSummary[];
  orders: Record<OrderStage, StageCount>;
  /** Late ones first. */
  openOrders: ZoneOrder[];
}

const STAGE: Partial<Record<Order["status"], OrderStage>> = {
  created: "needsDriver",
  assigned: "assigned",
  picked_up: "onWay",
  delivered: "delivered",
};
const ACTIVITY_ORDER: DriverActivity[] = ["free", "offered", "busy", "offline"];

/** One zone, from what the page already holds: drivers by where they are, orders by where they are delivered. */
export function viewZone(
  zoneId: string,
  zones: ZoneCollection,
  drivers: DriverSummary[],
  orders: Order[],
  simNow: number | null,
): ZoneView {
  const members = drivers
    .filter(({ position }) => position && zoneOf(position, zones)?.properties.id === zoneId)
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const inZone = orders.filter((order) => order.zone_id === zoneId);
  return {
    drivers: countActivities(members),
    members,
    orders: countStages(inZone, simNow),
    openOrders: lateFirst(inZone, simNow),
  };
}

const rank = ({ activity }: DriverSummary): number => ACTIVITY_ORDER.indexOf(activity);

function countActivities(drivers: DriverSummary[]): ActivityCounts {
  const counts: ActivityCounts = { free: 0, offered: 0, busy: 0, offline: 0 };
  for (const { activity } of drivers) counts[activity] += 1;
  return counts;
}

function countStages(orders: Order[], simNow: number | null): Record<OrderStage, StageCount> {
  const stages: Record<OrderStage, StageCount> = {
    needsDriver: { count: 0, late: 0 },
    assigned: { count: 0, late: 0 },
    onWay: { count: 0, late: 0 },
    delivered: { count: 0, late: 0 },
  };
  for (const order of orders) {
    const stage = STAGE[order.status];
    if (!stage) continue; // cancelled
    stages[stage].count += 1;
    if (isLate(order, simNow)) stages[stage].late += 1;
  }
  return stages;
}

/** The order list's own groups and facts, with every late order pulled to the top. */
function lateFirst(orders: Order[], simNow: number | null): ZoneOrder[] {
  const groups = groupOrders(orders, simNow);
  const rows = (["late", "needsDriver", "onTime"] as const).flatMap((group) =>
    groups[group].map((row) => ({ row, group })),
  );
  return rows.sort((a, b) => Number(isLate(b.row.order, simNow)) - Number(isLate(a.row.order, simNow)));
}
