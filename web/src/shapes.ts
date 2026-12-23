/** Every shape as SVG paths, so the map, the table heads and the phone cannot disagree. docs/DESIGN.md section 4. */
import type { DriverStatus } from "./contract";
import { PALETTE } from "./palette";

/** Markers and cap marks are drawn on a square grid of this size, centred on (16,16). */
export const MARKER_GRID = 32;

export type MarkerName = "free" | "offered" | "busy" | "busy-unknown" | "offline";

/** Painted in list order, bottom first. */
export interface ShapePart {
  path: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

const disc = (r: number) => `M${16 - r} 16a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const diamond = (h: number) => `M16 ${16 - h}L${16 + h} 16L16 ${16 + h}L${16 - h} 16Z`;
const ARROW = "M16 4L25 26L16 21L7 26Z";

const { white, slate, free, busy } = PALETTE;

export const MARKERS: Record<MarkerName, ShapePart[]> = {
  free: [
    { path: disc(9), fill: white },
    { path: disc(7), fill: free },
  ],
  offered: [
    { path: diamond(14), fill: white },
    { path: diamond(11), fill: busy },
    { path: diamond(6), fill: white },
  ],
  busy: [
    { path: ARROW, stroke: white, strokeWidth: 4 },
    { path: ARROW, fill: busy },
  ],
  "busy-unknown": [
    { path: disc(11), fill: white },
    { path: disc(9), fill: busy },
    { path: disc(3.5), fill: white },
  ],
  offline: [
    { path: disc(10), fill: white },
    { path: "M7 25L25 7", stroke: white, strokeWidth: 7 },
    { path: disc(6.5), fill: white, stroke: slate, strokeWidth: 3 },
    { path: "M8 24L24 8", stroke: slate, strokeWidth: 3 },
  ],
};

/** The marker of each state in one colour, for the cap of the phone stone. */
export const CAP_MARKS: Record<DriverStatus, string> = { free: disc(7), offered: diamond(11), busy: ARROW };

/** An exclamation mark on a 16 px grid. */
export const ALERT_MARK = "M6.5 1H9.5V10H6.5ZM6.5 12H9.5V15H6.5Z";
