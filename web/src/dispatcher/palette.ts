import type { DriverStatus } from "../contract";

/** One place for driver colours, so the map and the legend cannot disagree. */
export const STATUS_COLOURS: Record<DriverStatus, string> = {
  free: "#0b8f6a",
  offered: "#e08600",
  busy: "#2f5bd8",
};
export const OFFLINE_OPACITY = 0.3;
