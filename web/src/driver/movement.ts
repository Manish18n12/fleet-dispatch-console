/** Geometry for moving along a road line. */
import type { LatLng } from "../contract";

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Walks along a line and remembers how far it got. */
export class PathWalker {
  readonly lengthM: number;
  walkedM = 0;
  private readonly segments: number[];

  constructor(private readonly points: LatLng[]) {
    this.segments = points.slice(1).map((point, i) => distanceM(points[i], point));
    this.lengthM = this.segments.reduce((sum, length) => sum + length, 0);
  }

  /** Part of the line that is done, 0 to 1. */
  get progress(): number {
    return this.lengthM === 0 ? 1 : this.walkedM / this.lengthM;
  }

  advance(metres: number): LatLng {
    this.walkedM = Math.min(this.lengthM, this.walkedM + metres);
    let left = this.walkedM;
    for (const [i, length] of this.segments.entries()) {
      if (left < length) {
        const from = this.points[i];
        const to = this.points[i + 1];
        const part = left / length;
        return { lat: from.lat + (to.lat - from.lat) * part, lng: from.lng + (to.lng - from.lng) * part };
      }
      left -= length;
    }
    return this.points[this.points.length - 1];
  }
}
