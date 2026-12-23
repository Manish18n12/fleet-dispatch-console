import type { LatLng, ZoneCollection } from "../contract";
import type { DriverActivity, DriverPlace } from "./fleet";
import { boundsOf, contains, type Zone } from "./zoneGeometry";

export type ActivityCounts = Record<DriverActivity, number>;

export interface ZoneCount {
  id: string;
  name: string;
  counts: ActivityCounts;
}

export interface ZoneCounts {
  /** North to south, as on the map. */
  zones: ZoneCount[];
  /** Drivers outside every zone, or without a position. With `zones` this adds up to every driver. */
  noZone: ActivityCounts;
}

const SOUTH_POLE = -90;

/** The first zone that contains the point, so a driver on a shared border counts once. */
export function zoneOf(position: LatLng, { features }: ZoneCollection): Zone | undefined {
  return features.find((zone) => contains(zone, position));
}

export function countByZone(drivers: DriverPlace[], zones: ZoneCollection): ZoneCounts {
  const rows = zones.features.map((zone) => ({ zone, counts: emptyCounts() }));
  const noZone = emptyCounts();
  for (const { activity, position } of drivers) {
    const home = position && zoneOf(position, zones);
    const row = rows.find(({ zone }) => zone === home);
    (row ? row.counts : noZone)[activity] += 1;
  }
  rows.sort((a, b) => northEdge(b.zone) - northEdge(a.zone));
  return { zones: rows.map(({ zone, counts }) => ({ ...zone.properties, counts })), noZone };
}

function emptyCounts(): ActivityCounts {
  return { free: 0, offered: 0, busy: 0, offline: 0 };
}

function northEdge(zone: Zone): number {
  return boundsOf(zone)?.north ?? SOUTH_POLE;
}
