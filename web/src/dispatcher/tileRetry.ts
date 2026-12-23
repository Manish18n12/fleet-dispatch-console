/** Asks again for street map tiles that failed. MapLibre never does, which would leave a hole in the map. */
export const RETRY_AFTER_MS = [1_000, 3_000, 10_000];

export interface TileRef {
  sourceId: string;
  key: string;
  canonical: { x: number; y: number; z: number };
}

export class TileRetry {
  /** Tiles that failed and have not come yet, with the number of failures. */
  private missing = new Map<string, number>();
  private sourceMissing = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly askAgain: (tile: TileRef) => void,
    private readonly onStatus: (status: "ready" | "failed") => void,
  ) {}

  tileFailed(tile: TileRef): void {
    const failures = (this.missing.get(tile.key) ?? 0) + 1;
    this.missing.set(tile.key, failures);
    const delay = RETRY_AFTER_MS[failures - 1];
    if (delay === undefined) return this.onStatus("failed");
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.askAgain(tile);
    }, delay);
    this.timers.add(timer);
  }

  /** The list of tiles did not load, so none of its tiles will ever be asked for. */
  sourceFailed(): void {
    this.sourceMissing = true;
    this.onStatus("failed");
  }

  tileLoaded({ key }: TileRef): void {
    this.missing.delete(key);
    // One good tile does not make up for another that is still missing, or for another source.
    if (this.missing.size === 0 && !this.sourceMissing) this.onStatus("ready");
  }

  /** For a new street map or a closed page: nothing from before may be asked for again. */
  forget(): void {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.missing.clear();
    this.sourceMissing = false;
  }
}
