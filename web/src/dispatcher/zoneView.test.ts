import { expect, it } from "vitest";
import type { ZoneCollection } from "../contract";
import type { DriverActivity, DriverSummary } from "./fleet";
import { order } from "./testing/orders";
import { countByZone } from "./zoneCounts";
import { viewZone } from "./zoneView";

const box = (id: string, south: number, north: number): ZoneCollection["features"][number] => ({
  type: "Feature",
  properties: { id, name: `${id} Zone` },
  geometry: { type: "Polygon", coordinates: [[[80, south], [81, south], [81, north], [80, north], [80, south]]] },
});
const ZONES: ZoneCollection = { type: "FeatureCollection", features: [box("Z-SOUTH", 12, 13), box("Z-NORTH", 13, 14)] };
const driver = (id: string, activity: DriverActivity, lat: number | null): DriverSummary => ({
  id, name: id, controller: "sim", activity, position: lat === null ? null : { lat, lng: 80.5 },
});
const SIM_NOW = Date.parse("2026-12-23T09:00:00+05:30");
const at = (time: string) => `2026-12-23T${time}:00+05:30`;
const inZone = (id: string, status: "created" | "assigned" | "picked_up" | "delivered" | "cancelled", deadline: string) =>
  order({ id, status, zone_id: "Z-SOUTH", deadline: at(deadline), driver_id: status === "created" ? null : "D0001" });

const drivers = [
  driver("D0001", "busy", 12.5), driver("D0002", "free", 12.5), driver("D0003", "offline", 12.5),
  driver("D0004", "free", 13.5), driver("D0005", "free", null),
];
const orders = [
  inZone("O00001", "created", "09:45"),
  inZone("O00002", "created", "08:50"), // past its deadline
  inZone("O00003", "assigned", "09:45"),
  { ...inZone("O00004", "picked_up", "09:30"), eta: at("09:40") }, // will be late
  inZone("O00005", "delivered", "08:00"),
  inZone("O00006", "cancelled", "08:00"),
  order({ id: "O00007", zone_id: "Z-NORTH" }),
];
const view = viewZone("Z-SOUTH", ZONES, drivers, orders, SIM_NOW);

it("counts the zone's drivers as the zone table does, free ones first", () => {
  expect(view.drivers).toEqual({ free: 1, offered: 0, busy: 1, offline: 1 });
  expect(view.drivers).toEqual(countByZone(drivers, ZONES).zones.find(({ id }) => id === "Z-SOUTH")!.counts);
  expect(view.members.map(({ id }) => id)).toEqual(["D0002", "D0001", "D0003"]);
});

it("counts orders by status with the late ones, leaving out cancelled and other zones", () => {
  expect(view.orders).toEqual({
    needsDriver: { count: 2, late: 1 },
    assigned: { count: 1, late: 0 },
    onWay: { count: 1, late: 1 },
    delivered: { count: 1, late: 0 },
  });
});

it("lists open orders with the late ones first", () => {
  expect(view.openOrders.map(({ row }) => row.order.id)).toEqual(["O00004", "O00002", "O00001", "O00003"]);
});
