import type { LatLng, ZoneCollection } from "../contract";

export type Zone = ZoneCollection["features"][number];

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Null for a polygon with no points. */
export function boundsOf(zone: Zone): Bounds | null {
  const points = zone.geometry.coordinates.flat();
  if (points.length === 0) return null;
  const lngs = points.map(([lng]) => lng);
  const lats = points.map(([, lat]) => lat);
  return { west: Math.min(...lngs), south: Math.min(...lats), east: Math.max(...lngs), north: Math.max(...lats) };
}

/**
 * Counts how often a line going east from the point crosses the outline: an odd number means inside.
 * Holes are rings too, so they work the same way. A point on a shared border is in one zone only.
 */
export function contains(zone: Zone, { lat, lng }: LatLng): boolean {
  let inside = false;
  for (const ring of zone.geometry.coordinates) {
    ring.forEach(([lngA, latA], index) => {
      const [lngB, latB] = ring[(index + 1) % ring.length];
      const crossesLat = latA > lat !== latB > lat;
      if (crossesLat && lng < lngA + ((lat - latA) / (latB - latA)) * (lngB - lngA)) inside = !inside;
    });
  }
  return inside;
}
