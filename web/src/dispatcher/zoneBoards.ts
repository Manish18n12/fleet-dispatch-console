import type { ZoneCollection } from "../contract";
import { coveredEdges, type Edges } from "./mapFrame";
import { boundsOf, type Bounds } from "./zoneGeometry";

const INSET_PX = 6;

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
 * Where the top left corner of a board goes: in the top left of the part of its zone that is visible,
 * which is inside `free`, the part of the map under no panel. Null when that part is too small to hold it.
 */
export function boardPosition(zone: ScreenBox, board: Size, free: ScreenBox): { x: number; y: number } | null {
  const left = Math.max(free.left, zone.left);
  const top = Math.max(free.top, zone.top);
  const width = Math.min(free.right, zone.right) - left;
  const height = Math.min(free.bottom, zone.bottom) - top;
  if (width < board.width + 2 * INSET_PX || height < board.height + 2 * INSET_PX) return null;
  return { x: Math.round(left + INSET_PX), y: Math.round(top + INSET_PX) };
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
  private covered: Edges = coveredEdges(false);

  /** `parent` is where the map listens, so dragging and zooming still work with the pointer on a board. */
  constructor(
    parent: HTMLElement,
    private readonly container: HTMLElement,
    private readonly toScreen: (lng: number, lat: number) => { x: number; y: number },
  ) {
    this.root.className = "zone-boards";
    this.root.ariaHidden = "true"; // the table beside the map says the same, and opens the same
    parent.append(this.root);
  }

  setZones({ features }: ZoneCollection): void {
    this.boards = features.flatMap((zone) => {
      const bounds = boundsOf(zone);
      return bounds ? [{ id: zone.properties.id, bounds, ...createBoard(zone.properties) }] : [];
    });
    this.root.replaceChildren(...this.boards.map((board) => board.element));
    this.showFree();
  }

  setFree(free: FreeByZone): void {
    this.free = free;
    this.showFree();
  }

  setCovered(covered: Edges): void {
    this.covered = covered;
    this.place();
  }

  /** Call when the map moved. Reads every size before it writes, so the browser does one layout. */
  place(): void {
    const { top, right, bottom, left } = this.covered;
    const free = { left, top, right: this.container.clientWidth - right, bottom: this.container.clientHeight - bottom };
    const positions = this.boards.map(({ bounds, element }) => {
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      return boardPosition(this.boxOf(bounds), size, free);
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

/** The ID of the zone whose board was pressed, or null. */
export function boardZoneId(target: EventTarget | null): string | null {
  return (target instanceof Element && target.closest<HTMLElement>(".zone-board")?.dataset.zone) || null;
}

function createBoard({ id, name }: { id: string; name: string }): { element: HTMLElement; free: HTMLElement } {
  const element = document.createElement("div");
  element.className = "board zone-board";
  element.dataset.zone = id;
  const title = document.createElement("span");
  title.textContent = name;
  const free = document.createElement("span");
  element.append(title, free);
  return { element, free };
}
