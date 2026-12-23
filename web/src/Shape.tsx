import { ALERT_MARK, MARKER_GRID, type ShapePart } from "./shapes";

/** Draws a marker as SVG. The words next to it say what it means, so screen readers skip it. */
export function Shape({ parts, size, grid = MARKER_GRID }: { parts: ShapePart[]; size: number; grid?: number }) {
  return (
    <svg width={size} height={size} viewBox={`0 0 ${grid} ${grid}`} aria-hidden="true">
      {parts.map(({ path, fill = "none", stroke, strokeWidth }, index) => (
        <path key={index} d={path} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />
      ))}
    </svg>
  );
}

export function AlertMark() {
  return (
    <svg className="alert-mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={ALERT_MARK} fill="currentColor" />
    </svg>
  );
}
