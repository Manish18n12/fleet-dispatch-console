/**
 * The driver's queue, kept in IndexedDB so it survives a lost connection and a page reload.
 * CONTRACTS.md §4.3: seq goes up by 1 per driver, is never reused, and an item leaves only after its ack.
 * Two tabs of one browser share this database, so every item says which tab and which run it belongs to.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { QueuedItem } from "./protocol";

export interface QueuedRecord {
  driver_id: string;
  tab_id: string;
  run_id: string;
  seq: number;
  sim_ts: string;
  queued_at: number;
  created_offline: boolean;
  item: QueuedItem;
}

/** Road metres driven so far for one order. */
export interface Trip {
  order_id: string;
  distance_m: number;
}

interface DriverMeta {
  driver_id: string;
  highest_seq: number;
  /** The run the trip belongs to. */
  run_id: string | null;
  trip: Trip | null;
}

interface DriverDb extends DBSchema {
  outbox: { key: [string, number]; value: QueuedRecord };
  meta: { key: string; value: DriverMeta };
}

const DB_NAME = "fleet-driver";

export class Outbox {
  /** This tab's waiting items in seq order. A copy of what is in IndexedDB. */
  items: readonly QueuedRecord[] = [];
  trip: Trip | null = null;
  runId: string | null = null;

  private constructor(
    private readonly db: IDBPDatabase<DriverDb>,
    private readonly driverId: string,
    private readonly tabId: string,
  ) {}

  static async open(driverId: string, tabId: string): Promise<Outbox> {
    const db = await openDB<DriverDb>(DB_NAME, 1, {
      upgrade(database) {
        database.createObjectStore("outbox", { keyPath: ["driver_id", "seq"] });
        database.createObjectStore("meta", { keyPath: "driver_id" });
      },
    });
    const outbox = new Outbox(db, driverId, tabId);
    const meta = await db.get("meta", driverId);
    outbox.trip = meta?.trip ?? null;
    outbox.runId = meta?.run_id ?? null;
    return outbox;
  }

  close(): void {
    this.db.close();
  }

  /** Gives the item the next seq and stores both in one transaction, so a crash cannot reuse a seq. */
  async add(entry: Pick<QueuedRecord, "item" | "sim_ts" | "created_offline">, trip: Trip | null): Promise<void> {
    if (!this.runId) throw new Error("Nothing can be queued before the server named the run.");
    const tx = this.db.transaction(["outbox", "meta"], "readwrite");
    const meta = await tx.objectStore("meta").get(this.driverId);
    const seq = (meta?.highest_seq ?? 0) + 1;
    const ids = { driver_id: this.driverId, tab_id: this.tabId, run_id: this.runId, seq };
    const record: QueuedRecord = { ...entry, ...ids, queued_at: Date.now() };
    await tx.objectStore("outbox").add(record);
    await tx.objectStore("meta").put({ driver_id: this.driverId, highest_seq: seq, run_id: this.runId, trip });
    await tx.done;
    this.items = [...this.items, record];
    this.trip = trip;
  }

  /** Call only after the server acked this seq. */
  async remove(seq: number): Promise<void> {
    await this.db.delete("outbox", [this.driverId, seq]);
    this.items = this.items.filter((record) => record.seq !== seq);
  }

  /**
   * Call with every hello, before anything is sent. Items and the trip of another run are thrown away:
   * order O00001 of that run is not the O00001 of this one. The seq still counts up.
   */
  async startRun(runId: string): Promise<void> {
    const tx = this.db.transaction(["outbox", "meta"], "readwrite");
    const meta = await tx.objectStore("meta").get(this.driverId);
    const trip = meta?.run_id === runId ? meta.trip : null;
    const highest_seq = meta?.highest_seq ?? 0;
    await tx.objectStore("meta").put({ driver_id: this.driverId, highest_seq, run_id: runId, trip });
    for (const record of await tx.objectStore("outbox").getAll(this.allSeqs())) {
      if (record.run_id !== runId) await tx.objectStore("outbox").delete([this.driverId, record.seq]);
    }
    await tx.done;
    this.runId = runId;
    this.trip = trip;
    this.items = this.items.filter((record) => record.run_id === runId);
  }

  /**
   * Makes the queue of the tab that was in charge ours: usually this page before a reload.
   * With no tab in charge every saved item is taken.
   */
  async adoptFrom(activeTab: string | null): Promise<void> {
    const tx = this.db.transaction("outbox", "readwrite");
    const mine: QueuedRecord[] = [];
    for (const record of await tx.store.getAll(this.allSeqs())) {
      if (activeTab !== null && record.tab_id !== activeTab && record.tab_id !== this.tabId) continue;
      const adopted = { ...record, tab_id: this.tabId };
      await tx.store.put(adopted);
      mine.push(adopted);
    }
    await tx.done;
    this.items = mine;
  }

  /** Drops our items the server already handled, and never numbers below its last_seq. */
  async syncWithServer(lastSeq: number): Promise<void> {
    const tx = this.db.transaction(["outbox", "meta"], "readwrite");
    for (const { seq } of this.items) {
      if (seq <= lastSeq) await tx.objectStore("outbox").delete([this.driverId, seq]);
    }
    const meta = await tx.objectStore("meta").get(this.driverId);
    const highest_seq = Math.max(meta?.highest_seq ?? 0, lastSeq);
    const base = meta ?? { driver_id: this.driverId, run_id: this.runId, trip: this.trip };
    await tx.objectStore("meta").put({ ...base, highest_seq });
    await tx.done;
    this.items = this.items.filter((record) => record.seq > lastSeq);
  }

  /** Gives up this tab's items and returns them. Items another tab has adopted are not ours any more. */
  async abandon(): Promise<QueuedRecord[]> {
    const tx = this.db.transaction("outbox", "readwrite");
    const all = await tx.store.getAll(this.allSeqs());
    const mine = all.filter((record) => record.tab_id === this.tabId);
    for (const { seq } of mine) await tx.store.delete([this.driverId, seq]);
    await tx.done;
    this.items = [];
    return mine;
  }

  private allSeqs(): IDBKeyRange {
    return IDBKeyRange.bound([this.driverId, 0], [this.driverId, Number.MAX_SAFE_INTEGER]);
  }
}
