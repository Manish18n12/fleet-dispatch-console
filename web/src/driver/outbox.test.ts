import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { Outbox } from "./outbox";

const gps = { item: { kind: "gps", lat: 13, lng: 80, accuracy_m: 5 }, sim_ts: "2026-12-23T03:30:00Z", created_offline: false } as const;
const open = async (tabId = "tab-a", driverId = "D0001") => {
  const outbox = await Outbox.open(driverId, tabId);
  await outbox.startRun("run-1");
  return outbox;
};
const seqs = (outbox: Outbox) => outbox.items.map((record) => record.seq);

describe("Outbox", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it("numbers items 1, 2, 3 and keeps them after a page reload", async () => {
    const outbox = await open();
    for (let i = 0; i < 3; i++) await outbox.add(gps, null);
    outbox.close();
    const reloaded = await open("tab-b");
    await reloaded.adoptFrom("tab-a");
    expect(seqs(reloaded)).toEqual([1, 2, 3]);
  });

  it("never reuses a seq, even when the queue is empty after a reload", async () => {
    const outbox = await open();
    await outbox.add(gps, null);
    await outbox.remove(1);
    outbox.close();
    const reopened = await open();
    await reopened.add(gps, null);
    expect(seqs(reopened)).toEqual([2]);
  });

  it("continues above the server's last_seq in a fresh browser", async () => {
    const outbox = await open();
    await outbox.syncWithServer(56);
    await outbox.add(gps, null);
    expect(seqs(outbox)).toEqual([57]);
  });

  it("drops items the server already applied and keeps the rest", async () => {
    const outbox = await open();
    for (let i = 0; i < 4; i++) await outbox.add(gps, null);
    await outbox.syncWithServer(2);
    expect(seqs(outbox)).toEqual([3, 4]);
  });

  it("throws away the queue and the trip of an older run, and still counts up", async () => {
    const outbox = await open();
    for (let i = 0; i < 3; i++) await outbox.add(gps, { order_id: "O00001", distance_m: 900 });
    outbox.close();
    const reloaded = await Outbox.open("D0001", "tab-b");
    await reloaded.startRun("run-2");
    await reloaded.adoptFrom(null);
    await reloaded.syncWithServer(0);
    expect(reloaded.items).toEqual([]);
    expect(reloaded.trip).toBeNull();
    await reloaded.add(gps, null);
    expect(seqs(reloaded)).toEqual([4]);
  });

  it("throws away old-run items that an offline tab adds after another tab saw the new run", async () => {
    const [offline, fresh] = [await open("tab-a"), await open("tab-b")];
    await fresh.startRun("run-2");
    await offline.add(gps, null);
    await offline.startRun("run-2");
    expect(offline.items).toEqual([]);
    await fresh.adoptFrom(null);
    expect(fresh.items).toEqual([]);
  });

  it("never drops, sends or gives up the items of another tab", async () => {
    const [a, b] = [await open("tab-a"), await open("tab-b")];
    await a.add(gps, null);
    await b.add(gps, null);
    await b.syncWithServer(2);
    expect(await b.abandon()).toEqual([]);
    expect((await a.abandon()).map((record) => record.seq)).toEqual([1]);
  });

  it("takes over only the queue of the tab in charge", async () => {
    const [inCharge, replaced] = [await open("tab-a"), await open("tab-b")];
    await inCharge.add(gps, null);
    await replaced.add(gps, null);
    const next = await open("tab-c");
    await next.adoptFrom("tab-a");
    expect(seqs(next)).toEqual([1]);
    expect(await inCharge.abandon()).toEqual([]);
  });

  it("gives two tabs different seqs", async () => {
    const [a, b] = [await open("tab-a"), await open("tab-b")];
    await Promise.all([a.add(gps, null), b.add(gps, null), a.add(gps, null)]);
    expect([...seqs(a), ...seqs(b)].sort()).toEqual([1, 2, 3]);
  });

  it("keeps drivers apart and orders seq as numbers, not text", async () => {
    const other = await open("tab-a", "D0002");
    await other.add(gps, null);
    const outbox = await open();
    await outbox.syncWithServer(8);
    for (let i = 0; i < 3; i++) await outbox.add(gps, { order_id: "O00001", distance_m: i });
    outbox.close();
    const reopened = await open("tab-b");
    await reopened.adoptFrom(null);
    expect(seqs(reopened)).toEqual([9, 10, 11]);
    expect(reopened.trip).toEqual({ order_id: "O00001", distance_m: 2 });
  });
});
