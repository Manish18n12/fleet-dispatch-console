/**
 * A stand-in for the backend that follows CONTRACTS.md §2 and §4.3, for tests and for working on this page alone.
 * Run it by itself (it offers a new order to every taken-over free driver):
 *   node src/driver/testing/fakeServer.ts
 *   BACKEND_URL=http://localhost:8182 npx vite --port 5182
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { Driver, LatLng, Order } from "../../contract";
import type { AckMessage, Offer, QueuedItem, QueuedMessage, ServerMessage, TabMessage } from "../protocol";

interface Options {
  offerMs?: number;
  speed?: number;
}

interface FakeDriver {
  id: string;
  name: string;
  status: Driver["status"];
  controller: Driver["controller"];
  loc: LatLng;
  sim_ts: string | null;
  last_seq: number;
}

/** What the server did with one queued message. */
interface Handled {
  driver_id: string;
  message: QueuedMessage;
  result: AckMessage["result"];
}

type Refusal = { code: string; message: string } | null;

const START_SIM = Date.parse("2026-12-23T09:00:00+05:30");
const PICKUP: LatLng = { lat: 13.0604, lng: 80.2496 };
const DROPOFF: LatLng = { lat: 13.0418, lng: 80.2341 };
const METRES_PER_DEGREE = 111_000;

/** A line with one corner, like two streets. */
function roadRoute(from: LatLng, to: LatLng) {
  const northSouth = Math.abs(to.lat - from.lat) * METRES_PER_DEGREE;
  const eastWest = Math.abs(to.lng - from.lng) * METRES_PER_DEGREE * Math.cos((from.lat * Math.PI) / 180);
  const coordinates = [[from.lng, from.lat], [from.lng, to.lat], [to.lng, to.lat]];
  const distance_m = northSouth + eastWest;
  return { line: { type: "LineString", coordinates }, distance_m, duration_s: distance_m / (25 / 3.6) };
}

export class FakeServer {
  readonly handled: Handled[] = [];
  /** Every takeover and release, in order. */
  readonly controls: { driver_id: string; type: "takeover" | "release" }[] = [];
  /** `lost`: messages are applied but the acks never arrive. `deaf`: messages are not even read. */
  acks: "normal" | "lost" | "deaf" = "normal";
  /** True: a release is lost on the way, as when the connection dies at that moment. */
  loseReleases = false;
  readonly drivers = new Map<string, FakeDriver>();
  readonly orders = new Map<string, Order>();
  private readonly offerMs: number;
  private readonly speed: number;
  private runId = "";
  private paused = false;
  /** The simulated clock said `simMs` at real time `realMs`. */
  private clock = { simMs: START_SIM, realMs: Date.now() };
  private orderCount = 0;
  private http: Server | null = null;
  private sockets: WebSocketServer | null = null;
  private readonly tabs = new Map<WebSocket, string>();
  /** The tab in charge of each driver. It stays in charge while its connection is lost. */
  private readonly active = new Map<string, { tabId: string; socket: WebSocket }>();
  /** Like a simulator that stands still without a word: no clock messages, and `sim_now` does not move. */
  private stalled = false;
  /** Items the old tab sends between the new tab's hello and its takeover. */
  itemsBeforeTakeover = 0;
  private clockTimer: NodeJS.Timeout | undefined;
  private readonly offerTimers = new Map<string, NodeJS.Timeout>();

  constructor({ offerMs = 30_000, speed = 10 }: Options = {}) {
    this.offerMs = offerMs;
    this.speed = speed;
    this.reset();
  }

  /** Like POST /api/admin/reset: a new run, everything from the start. Open tabs get a new hello. */
  reset(): void {
    this.runId = randomUUID();
    this.paused = false;
    this.clock = { simMs: START_SIM, realMs: Date.now() };
    this.orderCount = 0;
    this.active.clear();
    this.orders.clear();
    this.offerTimers.forEach(clearTimeout);
    this.offerTimers.clear();
    for (const [i, name] of ["Arun K", "Priya S", "Vijay R"].entries()) {
      const loc = { lat: 13.07 + i * 0.01, lng: 80.26 };
      const id = `D000${i + 1}`;
      this.drivers.set(id, { id, name, status: "free", controller: "sim", loc, sim_ts: null, last_seq: 0 });
    }
    this.tabs.forEach((driverId, socket) => this.sendHello(socket, driverId));
  }

  /** Like a reset with fewer drivers. */
  removeDriver(id: string): void {
    this.drivers.delete(id);
    this.tabs.forEach((driverId, socket) => driverId === id && socket.close(4404));
  }

  /** Like a backend restart: the database is the same, but it no longer knows which tab is in charge. */
  forgetTabs(): void {
    this.active.clear();
  }

  stall(): void {
    this.clock = { simMs: Date.parse(this.simNow()), realMs: Date.now() };
    this.stalled = true;
  }

  private sendClock(): void {
    if (this.stalled) return;
    for (const socket of this.tabs.keys()) this.send(socket, { type: "clock", ...this.clockState() });
  }

  setPaused(paused: boolean): void {
    this.clock = { simMs: Date.parse(this.simNow()), realMs: Date.now() };
    this.paused = paused;
    this.sendClock();
  }

  /** State survives stop and start, like a backend whose database stays up. Returns the port. */
  start(port = 0): Promise<number> {
    const http = createServer((req, res) => this.onRequest(req, res));
    this.http = http;
    this.clockTimer = setInterval(() => this.sendClock(), 1000);
    this.sockets = new WebSocketServer({ server: http });
    this.sockets.on("connection", (socket, req) => this.onConnection(socket, req));
    return new Promise((resolve) => http.listen(port, () => resolve((http.address() as AddressInfo).port)));
  }

  async stop(): Promise<void> {
    clearInterval(this.clockTimer);
    this.dropConnections();
    this.sockets?.close();
    this.http?.closeAllConnections();
    await new Promise((resolve) => (this.http ? this.http.close(resolve) : resolve(null)));
    this.http = null;
  }

  dropConnections(): void {
    this.sockets?.clients.forEach((socket) => socket.terminate());
  }

  simNow(): string {
    const sinceUpdate = this.paused || this.stalled ? 0 : (Date.now() - this.clock.realMs) * this.speed;
    return new Date(this.clock.simMs + sinceUpdate).toISOString();
  }

  private clockState() {
    return { sim_now: this.simNow(), speed: this.speed, paused: this.paused };
  }

  /** Assigns a new order to a free driver. */
  offer(driverId: string, pickup = PICKUP, dropoff = DROPOFF): Order {
    const driver = this.driver(driverId);
    if (driver.status !== "free") throw new Error(`Driver ${driverId} is not free.`);
    this.orderCount += 1;
    const id = `O${String(this.orderCount).padStart(5, "0")}`;
    const created_sim = this.simNow();
    const inMinutes = (minutes: number) => new Date(Date.parse(created_sim) + minutes * 60_000).toISOString();
    const order: Order = {
      id, status: "assigned", pickup, dropoff, pickup_label: "Anna Salai", dropoff_label: "RK Mutt Road", zone_id: "Z-CENTRAL", created_sim, deadline: inMinutes(40),
      driver_id: driverId, eta: inMinutes(25), delay_min: 0, at_risk: false, picked_up_sim: null,
      delivered_sim: null, distance_m: null,
      offer: { assignment_id: this.orderCount, expires_at: new Date(Date.now() + this.offerMs).toISOString() },
    };
    this.orders.set(id, order);
    driver.status = "offered";
    this.offerTimers.set(id, setTimeout(() => this.closeOffer(order, "expired"), this.offerMs));
    this.sendTo(driverId, { type: "offer", ...this.pendingOffer(driverId)! });
    return order;
  }

  /** Adds an incident delay, as a voice note would. */
  delayOrder(orderId: string, minutes: number): void {
    const order = this.orders.get(orderId)!;
    order.delay_min += minutes;
    order.eta = new Date(Date.parse(order.eta!) + minutes * 60_000).toISOString();
    order.at_risk = Date.parse(order.eta) > Date.parse(order.deadline);
    this.sendTo(order.driver_id!, { type: "order", order });
  }

  private driver(id: string): FakeDriver {
    const driver = this.drivers.get(id);
    if (!driver) throw new Error(`No driver ${id}.`);
    return driver;
  }

  private closeOffer(order: Order, result: "expired" | "cancelled"): void {
    const driverId = order.driver_id!;
    this.reopen(order);
    this.sendTo(driverId, { type: "offer_closed", order_id: order.id, result });
  }

  private reopen(order: Order): void {
    this.driver(order.driver_id!).status = "free";
    Object.assign(order, { status: "created", driver_id: null, offer: null });
    clearTimeout(this.offerTimers.get(order.id));
  }

  private currentOrder(driverId: string): Order | null {
    const open = [...this.orders.values()].filter((o) => o.status === "assigned" || o.status === "picked_up");
    return open.find((order) => order.driver_id === driverId) ?? null;
  }

  private pendingOffer(driverId: string): Offer | null {
    const order = this.currentOrder(driverId);
    if (!order?.offer) return null;
    const { id, pickup, dropoff, deadline, offer } = order;
    return { order_id: id, pickup, dropoff, deadline, expires_at: offer.expires_at };
  }

  private toDriver({ last_seq: _, ...driver }: FakeDriver): Driver {
    return { ...driver, online: true, zone_id: "Z-CENTRAL", current_order_id: this.currentOrder(driver.id)?.id ?? null };
  }

  // --- REST ---

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", "http://fake");
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/drivers") return reply(200, [...this.drivers.values()].map((d) => this.toDriver(d)));
    if (url.pathname === "/api/route") {
      const [from, to] = ["from", "to"].map((name) => {
        const [lat, lng] = (url.searchParams.get(name) ?? "").split(",").map(Number);
        return { lat, lng };
      });
      if (![from.lat, from.lng, to.lat, to.lng].every(Number.isFinite)) {
        return reply(422, { error: { code: "bad_point", message: "from and to must be lat,lng." } });
      }
      return reply(200, roadRoute(from, to));
    }
    const driver = this.drivers.get(url.pathname.replace("/api/drivers/", ""));
    if (driver) return reply(200, { ...this.toDriver(driver), current_order: this.currentOrder(driver.id) });
    return reply(404, { error: { code: "not_found", message: "Not found." } });
  }

  // --- WebSocket ---

  private onConnection(socket: WebSocket, req: IncomingMessage): void {
    const driverId = (req.url ?? "").replace("/ws/driver/", "");
    const driver = this.drivers.get(driverId);
    if (!driver) return socket.close(4404);
    this.tabs.set(socket, driverId);
    socket.on("close", () => this.tabs.delete(socket));
    socket.on("message", (data) => this.onMessage(socket, driverId, JSON.parse(String(data))));
    this.sendHello(socket, driverId);
  }

  private sendHello(socket: WebSocket, driverId: string): void {
    const driver = this.driver(driverId);
    this.send(socket, {
      type: "hello", driver: this.toDriver(driver), current_order: this.currentOrder(driverId),
      pending_offer: this.pendingOffer(driverId), last_seq: driver.last_seq, run_id: this.runId,
      active_tab: this.active.get(driverId)?.tabId ?? null, ...this.clockState(),
    });
  }

  private onMessage(socket: WebSocket, driverId: string, message: TabMessage): void {
    if (message.type === "takeover") this.takeOver(socket, driverId, message.tab_id);
    else if (message.type === "release") {
      if (this.loseReleases) return;
      if (this.driver(driverId).status === "busy") {
        this.send(socket, { type: "error", code: "order_active", message: "Finish the order first." });
        return;
      }
      this.controls.push({ driver_id: driverId, type: "release" });
      this.driver(driverId).controller = "sim";
      this.active.delete(driverId);
      this.send(socket, { type: "control", controller: "sim", last_seq: this.driver(driverId).last_seq });
    } else if (message.type === "queued") this.onQueued(socket, driverId, message);
    else this.send(socket, { type: "error", code: "unknown_type" });
  }

  private takeOver(socket: WebSocket, driverId: string, tabId: string): void {
    this.controls.push({ driver_id: driverId, type: "takeover" });
    const old = this.active.get(driverId)?.socket;
    if (old && old !== socket && old.readyState === old.OPEN) {
      this.send(old, { type: "replaced", message: "This driver was taken over in another tab." });
      old.close(4001);
    }
    this.active.set(driverId, { tabId, socket });
    this.driver(driverId).controller = "human";
    this.driver(driverId).last_seq += this.itemsBeforeTakeover;
    this.send(socket, { type: "control", controller: "human", last_seq: this.driver(driverId).last_seq });
  }

  private onQueued(socket: WebSocket, driverId: string, message: QueuedMessage): void {
    if (this.acks === "deaf") return;
    const driver = this.driver(driverId);
    const { seq, item, sim_ts } = message;
    let error: Refusal = null;
    let result: AckMessage["result"] = "duplicate";
    if (seq > driver.last_seq) {
      error = this.apply(driver, item, sim_ts);
      result = error ? "rejected" : "applied";
      if (error?.code !== "not_taken_over") driver.last_seq = seq;
    }
    this.handled.push({ driver_id: driverId, message, result });
    if (this.acks === "normal") this.send(socket, { type: "ack", seq, result, error });
  }

  private apply(driver: FakeDriver, item: QueuedItem, sim_ts: string): Refusal {
    if (driver.controller === "sim") {
      return { code: "not_taken_over", message: `Driver ${driver.id} is not taken over.` };
    }
    if (item.kind === "gps") {
      driver.loc = { lat: item.lat, lng: item.lng };
      driver.sim_ts = sim_ts;
      return null;
    }
    if (item.kind === "voice_note") {
      return item.text.length > 0 && item.text.length <= 1000 ? null : { code: "bad_text", message: "Bad note." };
    }
    const order = this.orders.get(item.order_id);
    const mine = order?.driver_id === driver.id ? order : undefined;
    if (item.kind === "accept" || item.kind === "reject") {
      if (!mine?.offer) return { code: "offer_expired", message: `The offer for ${item.order_id} has expired.` };
      if (item.kind === "reject") this.reopen(mine);
      else {
        clearTimeout(this.offerTimers.get(mine.id));
        mine.offer = null;
        driver.status = "busy";
      }
    } else {
      const needed = item.kind === "picked_up" ? "assigned" : "picked_up";
      if (!mine || mine.status !== needed || mine.offer) {
        return { code: "bad_status", message: `Order ${item.order_id} cannot be changed to ${item.kind}.` };
      }
      if (item.kind === "delivered") {
        Object.assign(mine, { status: "delivered", delivered_sim: sim_ts, distance_m: item.distance_m });
        driver.status = "free";
      } else Object.assign(mine, { status: "picked_up", picked_up_sim: sim_ts });
    }
    if (mine) this.sendTo(driver.id, { type: "order", order: mine });
    return null;
  }

  private sendTo(driverId: string, message: ServerMessage): void {
    for (const [socket, id] of this.tabs) if (id === driverId) this.send(socket, message);
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

const AUTO_OFFER_EVERY_MS = 5000;

async function runAlone(): Promise<void> {
  const server = new FakeServer();
  const port = await server.start(Number(process.env.FAKE_PORT ?? 8182));
  setInterval(() => {
    for (const driver of server.drivers.values()) {
      if (driver.controller === "human" && driver.status === "free") server.offer(driver.id);
    }
  }, AUTO_OFFER_EVERY_MS);
  console.log(`Fake backend on http://localhost:${port}. Drivers: ${[...server.drivers.keys()].join(", ")}`);
}

if (process.argv[1]?.endsWith("fakeServer.ts")) void runAlone();
