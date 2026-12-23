/**
 * The map fills the window and white panels float over it. These are the edges they cover, so the zones,
 * the signs and the map's own controls can stay in the part that is still free.
 */
export interface Edges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** `--gap-panel` in theme.css; the header height and the panel width in dispatcher.css. */
const GAP_PX = 8;
const HEADER_PX = 48;
const PANEL_PX = 320;
/** Between the free part and the zones. */
const MARGIN_PX = 16;
const MOVE_MS = 200;

export function coveredEdges(panelOpen: boolean): Edges {
  const side = GAP_PX + PANEL_PX + GAP_PX;
  return { top: GAP_PX + HEADER_PX + GAP_PX, right: panelOpen ? side : 0, bottom: 0, left: side };
}

export function fitPadding(panelOpen: boolean): Edges {
  const { top, right, bottom, left } = coveredEdges(panelOpen);
  return { top: top + MARGIN_PX, right: right + MARGIN_PX, bottom: bottom + MARGIN_PX, left: left + MARGIN_PX };
}

/** How long the map takes to make room for a panel. */
export const moveMs = (reducedMotion: boolean): number => (reducedMotion ? 0 : MOVE_MS);
