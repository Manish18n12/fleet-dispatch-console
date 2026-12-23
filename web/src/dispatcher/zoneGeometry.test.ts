import { expect, it } from "vitest";
import type { ZoneCollection } from "../contract";
import { sharedBorders } from "./zoneGeometry";

type Feature = ZoneCollection["features"][number];

const strip = (id: string, south: number, north: number): Feature => ({
  type: "Feature",
  properties: { id, name: id },
  geometry: { type: "Polygon", coordinates: [[[80, south], [80, north], [81, north], [81, south], [80, south]]] },
});
const collection = (...features: Feature[]): ZoneCollection => ({ type: "FeatureCollection", features });

it("draws only the lines between zones, each one once, and no outer box", () => {
  const lines = sharedBorders(collection(strip("middle", 13.0, 13.1), strip("north", 13.1, 13.2), strip("south", 12.9, 13.0)));
  const between = lines.map((line) => ({ lat: line.map(([, lat]) => lat), lng: line.map(([lng]) => lng).sort() }));
  expect(between).toEqual([
    { lat: [13.1, 13.1], lng: [80, 81] },
    { lat: [13.0, 13.0], lng: [80, 81] },
  ]);
});

it("draws nothing for one zone, or none", () => {
  expect(sharedBorders(collection(strip("only", 13, 13.1)))).toEqual([]);
  expect(sharedBorders(collection())).toEqual([]);
});
