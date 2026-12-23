/** The session against the fake server, over real sockets, with short timers. */
import "./testing/browserStubs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriverSession } from "./session";
import { FakeServer } from "./testing/fakeServer";

const TICK_MS = 40;
let server: FakeServer;
let port: number;
let sessions: DriverSession[];

const until = (check: () => void) => vi.waitFor(check, { timeout: 4000, interval: 10 });
const phase = (session: DriverSession) => session.getState().work.phase;
const applied = (kind?: string) =>
  server.handled.filter((h) => h.result === "applied" && (!kind || h.message.item.kind === kind)).map((h) => h.message);
const allSeqs = () => server.handled.map((h) => h.message.seq);
const isIncreasing = (seqs: number[]) => seqs.every((seq, i) => i === 0 || seq > seqs[i - 1]);

const texts = (session: DriverSession) => session.getState().notices.map((notice) => notice.text);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function open(driverId = "D0001", firstRetryMs = 30): DriverSession {
  const options = { httpBase: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, tickMs: TICK_MS, firstRetryMs };
  const session = new DriverSession(driverId, options);
  sessions.push(session);
  void session.start();
  return session;
}

async function openAndTakeOver(firstRetryMs?: number): Promise<DriverSession> {
  const session = open("D0001", firstRetryMs);
  await until(() => expect(session.getState().connection).toBe("online"));
  session.takeOver();
  await until(() => expect(applied("gps").length).toBeGreaterThan(1));
  return session;
}

async function takeOverWithOffer(firstRetryMs?: number): Promise<DriverSession> {
  const session = await openAndTakeOver(firstRetryMs);
  server.offer("D0001");
  await until(() => expect(phase(session)).toBe("offered"));
  return session;
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  sessions = [];
  server = new FakeServer();
  port = await server.start();
});

afterEach(async () => {
  sessions.forEach((session) => session.stop());
  await server.stop();
});

describe("DriverSession", () => {
  it("sends nothing before take over, then one takeover and GPS with fresh sent_at", async () => {
    const session = open();
    await until(() => expect(session.getState().connection).toBe("online"));
    await new Promise((resolve) => setTimeout(resolve, TICK_MS * 3));
    expect(server.handled).toEqual([]);
    session.takeOver();
    session.takeOver();
    await until(() => expect(applied("gps").length).toBeGreaterThan(2));
    expect(server.controls).toEqual([{ driver_id: "D0001", type: "takeover" }]);
    const [first, second] = applied("gps");
    expect(first).toMatchObject({ seq: 1, backlog: false });
    expect(Date.parse(second.sim_ts)).toBeGreaterThan(Date.parse(first.sim_ts));
    expect(Math.abs(Date.now() - second.sent_at)).toBeLessThan(2000);
  });

  it("goes through accept, picked up and delivered", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await until(() => expect(session.getState().leg?.progress).toBeGreaterThan(0.1)); // some real metres, not a rounded-off 0
    await session.pickedUp();
    expect(phase(session)).toBe("to_dropoff");
    await session.delivered();
    expect(phase(session)).toBe("idle");
    await until(() => expect(server.orders.get("O00001")?.status).toBe("delivered"));
    expect(server.orders.get("O00001")!.distance_m).toBeGreaterThan(0);
    expect(session.getState().notices).toEqual([]);
  });

  it("queues a double tap only once", async () => {
    const session = await takeOverWithOffer();
    await Promise.all([session.accept(), session.accept(), session.reject()]);
    await until(() => expect(session.getState().waiting_steps).toBe(0));
    expect(applied("accept")).toHaveLength(1);
    expect(applied("reject")).toHaveLength(0);
  });

  it("queues while the server is down and sends everything in seq order when it is back", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await until(() => expect(session.getState().waiting_steps).toBe(0));
    await server.stop();
    await until(() => expect(session.getState().connection).toBe("offline"));
    await session.pickedUp();
    await session.sendVoiceNote("  Stuck in traffic  ");
    await session.delivered();
    await until(() => expect(session.getState().waiting).toBeGreaterThan(8));
    expect(session.getState().waiting_steps).toBe(3);

    await server.start(port);
    await until(() => expect(server.orders.get("O00001")?.status).toBe("delivered"));
    await until(() => expect(session.getState().waiting).toBeLessThan(3));
    const seqs = applied().map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1)); // no gap, no repeat, in order
    const steps = applied().filter((m) => m.item.kind !== "gps");
    expect(steps.map((m) => m.item.kind)).toEqual(["accept", "picked_up", "voice_note", "delivered"]);
    expect(steps.slice(1).every((m) => m.backlog)).toBe(true);
    expect(steps[2].item).toEqual({ kind: "voice_note", text: "Stuck in traffic" });
    const simTimes = applied().map((m) => Date.parse(m.sim_ts));
    expect(simTimes).toEqual([...simTimes].sort((a, b) => a - b));
    expect(session.getState().notices.at(-1)?.text).toMatch(/^Back online\. \d+ waiting updates were sent\.$/);
  });

  it("sends in-flight items again with the same seq and order when they were never read", async () => {
    const session = await openAndTakeOver();
    server.acks = "deaf";
    await session.sendVoiceNote("first");
    await session.sendVoiceNote("second");
    const before = server.handled.length;
    server.acks = "normal";
    server.dropConnections();
    await until(() => expect(applied("voice_note")).toHaveLength(2));
    expect(applied("voice_note").map((m) => m.item)).toEqual([
      { kind: "voice_note", text: "first" },
      { kind: "voice_note", text: "second" },
    ]);
    expect(isIncreasing(allSeqs())).toBe(true);
    expect(server.handled[before].message.seq).toBe(before + 1);
  });

  it("does not repeat items that were applied but whose ack was lost", async () => {
    const session = await openAndTakeOver();
    server.acks = "lost";
    await session.sendVoiceNote("only once");
    await until(() => expect(applied("voice_note")).toHaveLength(1));
    server.acks = "normal";
    server.dropConnections();
    await until(() => expect(session.getState().waiting_steps).toBe(0));
    expect(server.handled.filter((h) => h.message.item.kind === "voice_note")).toHaveLength(1);
    expect(server.handled.every((h) => h.result === "applied")).toBe(true);
  });

  it("stops driving when a reset hello comes on the open connection, and works again after take over", async () => {
    const session = await openAndTakeOver();
    server.reset();
    await until(() => expect(session.getState()).toMatchObject({ connection: "online", control: "none", waiting: 0 }));
    expect(texts(session)).toEqual([expect.stringMatching(/simulation was started again/)]);
    const count = server.handled.length;
    await pause(TICK_MS * 4);
    expect(server.handled).toHaveLength(count);
    const highest = Math.max(...allSeqs());
    server.handled.length = 0;
    session.takeOver();
    await until(() => expect(applied("gps").length).toBeGreaterThan(1));
    expect(allSeqs()[0]).toBe(highest + 1);
  });

  it("never sends a step of the old run to the same order number of the new run", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await session.pickedUp();
    await until(() => expect(server.orders.get("O00001")?.status).toBe("picked_up"));
    await server.stop();
    await until(() => expect(session.getState().connection).toBe("offline"));
    await session.delivered();
    server.reset();
    server.handled.length = 0;
    await server.start(port);
    await until(() => expect(session.getState()).toMatchObject({ connection: "online", control: "none", waiting: 0 }));
    session.takeOver();
    await until(() => expect(applied("gps").length).toBeGreaterThan(0));
    server.offer("D0001");
    await until(() => expect(phase(session)).toBe("offered"));
    await session.accept();
    await session.pickedUp();
    await until(() => expect(server.orders.get("O00001")?.status).toBe("picked_up"));
    await pause(TICK_MS * 3);
    expect(server.handled.map((h) => h.message.item.kind)).not.toContain("delivered");
    expect(server.orders.get("O00001")?.status).toBe("picked_up");
  });

  it("does not take the driver back after another tab took over while it was offline", async () => {
    const offline = await takeOverWithOffer(60_000); // stays offline until the "online" event
    await offline.accept();
    await until(() => expect(offline.getState().waiting_steps).toBe(0));
    window.dispatchEvent(new Event("offline"));
    const other = open();
    await until(() => expect(other.getState().connection).toBe("online"));
    other.takeOver();
    await until(() => expect(server.controls).toHaveLength(2));
    await offline.pickedUp();
    await offline.sendVoiceNote("Flat tyre");
    // The other tab's numbers pass ours, so last_seq is higher than our unsent steps.
    const count = server.handled.length;
    await until(() => expect(server.handled.length).toBeGreaterThan(count + 3));
    window.dispatchEvent(new Event("online"));
    await until(() => expect(offline.getState()).toMatchObject({ connection: "replaced", control: "none", waiting: 0 }));
    expect(texts(offline)).toEqual([
      "This driver was taken over in another tab.",
      'Not confirmed by the server: Picked up O00001, note "Flat tyre".',
    ]);
    expect(server.controls).toHaveLength(2);
    expect(applied("picked_up")).toEqual([]);
    expect(other.getState()).toMatchObject({ connection: "online", control: "held" });
  });

  it("takes the driver back after a server restart that forgot the tabs", async () => {
    const session = await openAndTakeOver();
    server.forgetTabs();
    server.dropConnections();
    await until(() => expect(server.controls).toHaveLength(2));
    expect(session.getState()).toMatchObject({ connection: "online", control: "held" });
  });

  it("stands still while the clock is paused, and moves again after it", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await until(() => expect(session.getState().leg?.progress).toBeGreaterThan(0));
    server.setPaused(true);
    await until(() => expect(session.getState().paused).toBe(true));
    await until(() => expect(session.getState().waiting).toBe(0));
    const from = server.handled.length;
    await until(() => expect(server.handled.length).toBeGreaterThan(from + 4));
    const points = server.handled.slice(from + 1).map(({ message }) => ({ at: message.sim_ts, item: message.item }));
    expect(points.every((point) => JSON.stringify(point) === JSON.stringify(points[0]))).toBe(true);
    const { progress } = session.getState().leg!;
    server.setPaused(false);
    await until(() => expect(session.getState().leg!.progress).toBeGreaterThan(progress));
  });

  it("reads paused from hello too", async () => {
    server.setPaused(true);
    const session = await openAndTakeOver();
    expect(session.getState().paused).toBe(true);
    expect(new Set(applied("gps").map((m) => m.sim_ts)).size).toBe(1);
  });

  it("shows the server's reason when an offline accept arrives after the offer expired", async () => {
    await server.stop();
    server = new FakeServer({ offerMs: 300 });
    await server.start(port);
    const session = await takeOverWithOffer();
    await server.stop();
    await until(() => expect(session.getState().connection).toBe("offline"));
    await session.accept();
    expect(phase(session)).toBe("to_pickup");
    await until(() => expect(server.orders.get("O00001")?.status).toBe("created"));
    await server.start(port);
    await until(() => expect(phase(session)).toBe("idle"));
    await until(() => expect(texts(session)).toContain("Accept was refused. The offer for O00001 has expired."));
    await until(() => expect(session.getState().waiting_steps).toBe(0));
  });

  it("closes an unanswered offer when the server says it expired", async () => {
    await server.stop();
    server = new FakeServer({ offerMs: 150 });
    await server.start(port);
    const session = await takeOverWithOffer();
    await until(() => expect(phase(session)).toBe("idle"));
    expect(session.getState().notices.at(-1)?.text).toBe("Order O00001 was not answered in time.");
    await session.accept();
    expect(applied("accept")).toHaveLength(0);
  });

  it("stops the old tab when another tab takes over, and the old one does not reconnect", async () => {
    const old = await openAndTakeOver();
    const fresh = open();
    await until(() => expect(fresh.getState().connection).toBe("online"));
    fresh.takeOver();
    await until(() => expect(old.getState()).toMatchObject({ connection: "replaced", control: "none" }));
    expect(old.getState().notices.at(-1)?.text).toBe("This driver was taken over in another tab.");
    await new Promise((resolve) => setTimeout(resolve, 200));
    window.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(old.getState().connection).toBe("replaced");
    expect(server.controls).toHaveLength(2);
    expect(fresh.getState()).toMatchObject({ connection: "online", control: "held" });
  });

  it("releases only after the queue is empty, then sends no more GPS", async () => {
    const session = await openAndTakeOver();
    session.release();
    await until(() => expect(server.controls.at(-1)?.type).toBe("release"));
    const count = server.handled.length;
    await until(() => expect(session.getState()).toMatchObject({ control: "none", waiting: 0 }));
    await new Promise((resolve) => setTimeout(resolve, TICK_MS * 4));
    expect(server.handled).toHaveLength(count);
  });

  it("stays in releasing until the server confirms, and asks again after a reconnect", async () => {
    const session = await openAndTakeOver();
    server.loseReleases = true;
    session.release();
    await pause(TICK_MS * 4);
    expect(session.getState()).toMatchObject({ control: "releasing", waiting: 0 });
    expect(server.drivers.get("D0001")?.controller).toBe("human");
    server.loseReleases = false;
    server.dropConnections();
    await until(() => expect(session.getState().control).toBe("none"));
    expect(server.drivers.get("D0001")?.controller).toBe("sim");
    expect(texts(session)).toEqual(["Released. The simulator is driving again."]);
  });

  it("goes on from the queued position after a page reload while offline", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await until(() => expect(session.getState().leg?.progress).toBeGreaterThan(0));
    await server.stop();
    await until(() => expect(session.getState().waiting).toBeGreaterThan(5));
    session.stop();
    await server.start(port);
    const reloaded = open();
    await until(() => expect(reloaded.getState().connection).toBe("online"));
    reloaded.takeOver();
    await until(() => expect(reloaded.getState().leg?.progress).toBeGreaterThan(0));
    const lats = applied("gps").map((m) => (m.item.kind === "gps" ? m.item.lat : 0));
    expect(lats).toEqual([...lats].sort((a, b) => b - a)); // always further south, never a jump back
    expect(isIncreasing(applied().map((m) => m.seq))).toBe(true);
  });

  it("follows the browser's offline and online events", async () => {
    const session = await openAndTakeOver();
    window.dispatchEvent(new Event("offline"));
    expect(session.getState().connection).toBe("offline");
    window.dispatchEvent(new Event("online"));
    await until(() => expect(session.getState()).toMatchObject({ connection: "online", control: "held" }));
  });

  it("numbers its items after what the old tab sent last, so none is taken for a repeat", async () => {
    server.itemsBeforeTakeover = 3;
    await openAndTakeOver();
    expect(server.handled.map((h) => h.result)).not.toContain("duplicate");
    expect(allSeqs()[0]).toBe(4);
  });

  it("goes back to the server's clock after the laptop slept", async () => {
    await openAndTakeOver();
    server.stall();
    const realNow = Date.now;
    const asleep = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 600_000);
    try {
      const before = server.handled.length;
      await until(() => expect(server.handled.length).toBeGreaterThan(before + 3));
      const lead = Date.parse(server.handled.at(-1)!.message.sim_ts) - Date.parse(server.simNow());
      expect(lead).toBeLessThanOrEqual(50_000); // 5 real seconds at 10x
    } finally {
      asleep.mockRestore();
    }
  });

  it("goes on driving when the server refuses a release because of an order", async () => {
    const session = await takeOverWithOffer();
    await session.accept();
    await until(() => expect(server.drivers.get("D0001")?.status).toBe("busy"));
    session.release();
    await until(() => expect(texts(session)).toContain("Finish the order first."));
    expect(session.getState().control).toBe("held");
    const before = applied("gps").length;
    await until(() => expect(applied("gps").length).toBeGreaterThan(before + 1));
  });

  it("stops for good when the driver is gone after a reset", async () => {
    const session = await openAndTakeOver();
    server.removeDriver("D0001");
    await until(() => expect(session.getState().connection).toBe("unknown_driver"));
    expect(session.getState().control).toBe("none");
  });

  it("says when the driver does not exist", async () => {
    const [missing, malformed] = [open("D0099"), open("../x")];
    await until(() => expect(missing.getState().connection).toBe("unknown_driver"));
    await until(() => expect(malformed.getState().connection).toBe("unknown_driver"));
  });
});
