/** Every shape as SVG paths, so the map, the table heads and the phone cannot disagree. docs/DESIGN.md section 4. */
import type { DriverStatus } from "./contract";
import { PALETTE } from "./palette";

/** Markers and cap marks are drawn on a square grid of this size, centred on (16,16). */
export const MARKER_GRID = 32;

export type MarkerName = "free" | "offered" | "busy" | "busy-unknown" | "late" | "late-unknown" | "offline";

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

const { white, ink, slate, free, busy, decide, late } = PALETTE;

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
  late: [
    { path: ARROW, stroke: white, strokeWidth: 4 },
    { path: ARROW, fill: late },
    { path: "M9 15.5H23V18.5H9Z", fill: white },
  ],
  "late-unknown": [
    { path: disc(11), fill: white },
    { path: disc(9), fill: late },
    { path: "M14.5 9.5H17.5V17.5H14.5ZM14.5 19.5H17.5V22.5H14.5Z", fill: white },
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

/** Drawn under the marker of the driver who is selected. */
export const SELECTED_RING: ShapePart[] = [
  { path: disc(14.5), stroke: white, strokeWidth: 3 },
  { path: disc(14), stroke: ink, strokeWidth: 2 },
];

export const STONE_GRID = 24;
const STONE = "M1 23V11Q1 1 11 1H13Q23 1 23 11V23Z";
const STONE_CAP = "M1 16V11Q1 1 11 1H13Q23 1 23 11V16Z";
const stone = (cap: string): ShapePart[] => [
  { path: STONE, fill: white },
  { path: STONE_CAP, fill: cap },
  { path: STONE, stroke: ink, strokeWidth: 1.5 },
];

/** The small kilometre stone of an order that needs someone: yellow with an empty seat, or red with "!". */
export const STONES: Record<"needsDriver" | "late", ShapePart[]> = {
  needsDriver: [...stone(decide), { path: "M8.5 8.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0Z", stroke: ink, strokeWidth: 2 }],
  late: [...stone(late), { path: "M10.5 3.5H13.5V9H10.5ZM10.5 10.5H13.5V13.5H10.5Z", fill: white }],
};

/** An exclamation mark on a 16 px grid. */
export const ALERT_MARK = "M6.5 1H9.5V10H6.5ZM6.5 12H9.5V15H6.5Z";
