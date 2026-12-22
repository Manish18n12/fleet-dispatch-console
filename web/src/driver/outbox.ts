/**
 * The driver's queue, kept in IndexedDB so it survives a lost connection and a page reload.
 * CONTRACTS.md §4.3: seq goes up by 1 per driver, is never reused, and an item leaves only after its ack.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { QueuedItem } from "./protocol";

export interface QueuedRecord {
  driver_id: string;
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
  trip: Trip | null;
}

interface DriverDb extends DBSchema {
  outbox: { key: [string, number]; value: QueuedRecord };
  meta: { key: string; value: DriverMeta };
}

const DB_NAME = "fleet-driver";

function itemsUpTo(driverId: string, seq: number): IDBKeyRange {
  return IDBKeyRange.bound([driverId, 0], [driverId, seq]);
}

export class Outbox {
  /** Waiting items in seq order. A copy of what is in IndexedDB. */
  items: readonly QueuedRecord[] = [];
  trip: Trip | null = null;

  private constructor(
    private readonly db: IDBPDatabase<DriverDb>,
    private readonly driverId: string,
  ) {}

  static async open(driverId: string): Promise<Outbox> {
    const db = await openDB<DriverDb>(DB_NAME, 1, {
      upgrade(database) {
        database.createObjectStore("outbox", { keyPath: ["driver_id", "seq"] });
        database.createObjectStore("meta", { keyPath: "driver_id" });
      },
    });
    const outbox = new Outbox(db, driverId);
    await outbox.syncWithServer(0);
    return outbox;
  }

  close(): void {
    this.db.close();
  }

  /** Gives the item the next seq and stores both in one transaction, so a crash cannot reuse a seq. */
  async add(entry: Pick<QueuedRecord, "item" | "sim_ts" | "created_offline">, trip: Trip | null): Promise<void> {
    const tx = this.db.transaction(["outbox", "meta"], "readwrite");
    const meta = await tx.objectStore("meta").get(this.driverId);
    const seq = (meta?.highest_seq ?? 0) + 1;
    const record: QueuedRecord = { ...entry, driver_id: this.driverId, seq, queued_at: Date.now() };
    await tx.objectStore("outbox").add(record);
    await tx.objectStore("meta").put({ driver_id: this.driverId, highest_seq: seq, trip });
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
   * Uses the server's last_seq: drops what it already applied and never numbers below it.
   * After a server reset last_seq is lower than ours. Then nothing is dropped and we keep counting up.
   */
  async syncWithServer(lastSeq: number): Promise<void> {
    const tx = this.db.transaction(["outbox", "meta"], "readwrite");
    await tx.objectStore("outbox").delete(itemsUpTo(this.driverId, lastSeq));
    const meta = await tx.objectStore("meta").get(this.driverId);
    const highest = Math.max(meta?.highest_seq ?? 0, lastSeq);
    const trip = meta?.trip ?? null;
    await tx.objectStore("meta").put({ driver_id: this.driverId, highest_seq: highest, trip });
    const items = await tx.objectStore("outbox").getAll(itemsUpTo(this.driverId, Number.MAX_SAFE_INTEGER));
    await tx.done;
    this.items = items;
    this.trip = trip;
  }
}
