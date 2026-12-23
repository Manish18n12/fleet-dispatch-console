import { describe, expect, it } from "vitest";
import type { DriverActivity, DriverPlace } from "./fleet";
import { countByZone } from "./zoneCounts";
import { contains, type Zone } from "./zoneGeometry";

type Ring = [number, number][];
const zone = (id: string, ...coordinates: Ring[]): Zone => ({
  type: "Feature", properties: { id, name: `${id} Zone` }, geometry: { type: "Polygon", coordinates },
});
const box = (west: number, south: number, east: number, north: number): Ring => [
  [west, south], [east, south], [east, north], [west, north], [west, south],
];
const driver = (activity: DriverActivity, lng: number, lat: number): DriverPlace => ({ activity, position: { lat, lng } });
const total = (counts: Record<DriverActivity, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0);

describe("point in polygon", () => {
  it("tells inside from outside", () => {
    const square = zone("Z", box(0, 0, 10, 10));
    expect(contains(square, { lng: 5, lat: 5 })).toBe(true);
    for (const [lng, lat] of [[-1, 5], [11, 5], [5, -1], [5, 11]]) expect(contains(square, { lng, lat })).toBe(false);
  });

  it("works for a zone with a dent and for one with a hole", () => {
    const dented = zone("Z", [[0, 0], [10, 0], [10, 10], [5, 2], [0, 10], [0, 0]]);
    expect(contains(dented, { lng: 5, lat: 6 })).toBe(false);
    expect(contains(dented, { lng: 1, lat: 6 })).toBe(true);
    const holed = zone("Z", box(0, 0, 10, 10), box(4, 4, 6, 6));
    expect(contains(holed, { lng: 5, lat: 5 })).toBe(false);
    expect(contains(holed, { lng: 2, lat: 5 })).toBe(true);
  });

  it("puts nobody in an empty polygon", () => {
    expect(contains(zone("Z"), { lng: 0, lat: 0 })).toBe(false);
    expect(contains(zone("Z", []), { lng: 0, lat: 0 })).toBe(false);
  });
});

describe("drivers by zone", () => {
  const zones = {
    type: "FeatureCollection" as const,
    features: [zone("EMPTY"), zone("SOUTH", box(0, 0, 10, 10)), zone("NORTH", box(0, 10, 10, 20))],
  };
  const drivers: DriverPlace[] = [
    driver("free", 5, 5), driver("busy", 5, 5), driver("offline", 5, 15), driver("offered", 5, 15),
    driver("free", 5, 10), // on the shared border
    driver("free", 50, 50), // outside every zone
    { activity: "offline", position: null },
  ];
  const { zones: rows, noZone } = countByZone(drivers, zones);

  it("counts by state, north first", () => {
    expect(rows.map(({ id }) => id)).toEqual(["NORTH", "SOUTH", "EMPTY"]);
    expect(rows[1].counts).toEqual({ free: 1, offered: 0, busy: 1, offline: 0 });
    expect(rows[2].counts).toEqual({ free: 0, offered: 0, busy: 0, offline: 0 });
  });

  it("keeps drivers outside all zones or without a position apart", () => {
    expect(noZone).toEqual({ free: 1, offered: 0, busy: 0, offline: 1 });
  });

  it("adds up to every driver, each counted once", () => {
    expect(rows.reduce((sum, { counts }) => sum + total(counts), total(noZone))).toBe(drivers.length);
  });
});
