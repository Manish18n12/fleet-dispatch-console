import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { Outbox } from "./outbox";

const gps = { item: { kind: "gps", lat: 13, lng: 80, accuracy_m: 5 }, sim_ts: "2026-12-23T03:30:00Z", created_offline: false } as const;
const seqs = (outbox: Outbox) => outbox.items.map((record) => record.seq);

describe("Outbox", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("numbers items 1, 2, 3 and keeps them after a page reload", async () => {
    const outbox = await Outbox.open("D0001");
    for (let i = 0; i < 3; i++) await outbox.add(gps, null);
    outbox.close();
    expect(seqs(await Outbox.open("D0001"))).toEqual([1, 2, 3]);
  });

  it("never reuses a seq, even when the queue is empty after a reload", async () => {
    const outbox = await Outbox.open("D0001");
    await outbox.add(gps, null);
    await outbox.remove(1);
    outbox.close();
    const reopened = await Outbox.open("D0001");
    await reopened.add(gps, null);
    expect(seqs(reopened)).toEqual([2]);
  });

  it("continues above the server's last_seq in a fresh browser", async () => {
    const outbox = await Outbox.open("D0001");
    await outbox.syncWithServer(56);
    await outbox.add(gps, null);
    expect(seqs(outbox)).toEqual([57]);
  });

  it("drops items the server already applied and keeps the rest", async () => {
    const outbox = await Outbox.open("D0001");
    for (let i = 0; i < 4; i++) await outbox.add(gps, null);
    await outbox.syncWithServer(2);
    expect(seqs(outbox)).toEqual([3, 4]);
  });

  it("keeps counting up when a server reset makes last_seq lower than ours", async () => {
    const outbox = await Outbox.open("D0001");
    for (let i = 0; i < 3; i++) await outbox.add(gps, null);
    await outbox.syncWithServer(0);
    await outbox.add(gps, null);
    expect(seqs(outbox)).toEqual([1, 2, 3, 4]);
  });

  it("gives two tabs different seqs", async () => {
    const [a, b] = [await Outbox.open("D0001"), await Outbox.open("D0001")];
    await Promise.all([a.add(gps, null), b.add(gps, null), a.add(gps, null)]);
    expect([...seqs(a), ...seqs(b)].sort()).toEqual([1, 2, 3]);
  });

  it("keeps drivers apart and orders seq as numbers, not text", async () => {
    const other = await Outbox.open("D0002");
    await other.add(gps, null);
    const outbox = await Outbox.open("D0001");
    await outbox.syncWithServer(8);
    for (let i = 0; i < 3; i++) await outbox.add(gps, { order_id: "O00001", distance_m: i });
    outbox.close();
    const reopened = await Outbox.open("D0001");
    expect(seqs(reopened)).toEqual([9, 10, 11]);
    expect(reopened.trip).toEqual({ order_id: "O00001", distance_m: 2 });
  });
});
