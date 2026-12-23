import type { ZoneCollection } from "../contract";
import { boundsOf, type Bounds } from "./zoneGeometry";

const GAP_TO_ZONE_PX = 8;
const GAP_TO_MAP_EDGE_PX = 12;
const MIN_VISIBLE_PX = 40;

/** Free drivers by zone ID, or null while they are not known. */
export type FreeByZone = ReadonlyMap<string, number> | null;

export interface Size {
  width: number;
  height: number;
}
/** A zone's box on the screen, in pixels from the top left of the map. */
export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where the top left corner of a board goes: outside the zone, so it covers no driver in it, or against the
 * map's edge when there is no room. Null when too little of the zone is visible.
 */
export function boardPosition(zone: ScreenBox, board: Size, map: Size): { x: number; y: number } | null {
  const top = Math.max(0, zone.top);
  const bottom = Math.min(map.height, zone.bottom);
  const visibleWidth = Math.min(map.width, zone.right) - Math.max(0, zone.left);
  if (bottom - top < MIN_VISIBLE_PX || visibleWidth < MIN_VISIBLE_PX) return null;
  return {
    x: Math.round(Math.max(GAP_TO_MAP_EDGE_PX, zone.left - GAP_TO_ZONE_PX - board.width)),
    y: Math.round((top + bottom - board.height) / 2),
  };
}

interface Board {
  id: string;
  bounds: Bounds;
  element: HTMLElement;
  free: HTMLElement;
}

/**
 * The sign board of each zone with its free drivers. HTML instead of a map text layer: map text needs fonts
 * from the internet, and zones must work without it.
 */
export class ZoneBoards {
  private readonly root = document.createElement("div");
  private boards: Board[] = [];
  private free: FreeByZone = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly toScreen: (lng: number, lat: number) => { x: number; y: number },
  ) {
    this.root.className = "zone-boards";
    this.root.ariaHidden = "true"; // the table beside the map says the same
    container.append(this.root);
  }

  setZones({ features }: ZoneCollection): void {
    this.boards = features.flatMap((zone) => {
      const bounds = boundsOf(zone);
      return bounds ? [{ id: zone.properties.id, bounds, ...createBoard(zone.properties.name) }] : [];
    });
    this.root.replaceChildren(...this.boards.map((board) => board.element));
    this.showFree();
  }

  setFree(free: FreeByZone): void {
    this.free = free;
    this.showFree();
  }

  /** Call when the map moved. Reads every size before it writes, so the browser does one layout. */
  place(): void {
    const map = { width: this.container.clientWidth, height: this.container.clientHeight };
    const positions = this.boards.map(({ bounds, element }) => {
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      return boardPosition(this.boxOf(bounds), size, map);
    });
    this.boards.forEach(({ element }, index) => {
      const position = positions[index];
      element.style.visibility = position ? "visible" : "hidden";
      if (position) element.style.transform = `translate(${position.x}px, ${position.y}px)`;
    });
  }

  remove(): void {
    this.root.remove();
  }

  private showFree(): void {
    for (const { id, free } of this.boards) free.textContent = `${this.free?.get(id) ?? "–"} free`;
    this.place();
  }

  private boxOf({ west, south, east, north }: Bounds): ScreenBox {
    const topLeft = this.toScreen(west, north);
    const bottomRight = this.toScreen(east, south);
    return { left: topLeft.x, top: topLeft.y, right: bottomRight.x, bottom: bottomRight.y };
  }
}

function createBoard(name: string): { element: HTMLElement; free: HTMLElement } {
  const element = document.createElement("div");
  element.className = "board zone-board";
  const title = document.createElement("span");
  title.textContent = name;
  const free = document.createElement("span");
  element.append(title, free);
  return { element, free };
}
