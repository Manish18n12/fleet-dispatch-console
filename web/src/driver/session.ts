/**
 * One driver page's connection to the server: takes over the driver, sends GPS and order steps from the
 * outbox, and reconnects by itself. It has no React in it; `useDriverSession` connects it to the page.
 */
import type { ClockState, Controller, Driver } from "../contract";
import { fetchDriver, fetchRoute } from "./api";
import { Outbox, type QueuedRecord } from "./outbox";
import {
  MAX_NOTE_LENGTH,
  REPLACED_CLOSE_CODE,
  UNKNOWN_DRIVER_CLOSE_CODE,
  type AckMessage,
  type HelloMessage,
  type QueuedItem,
  type ServerMessage,
  type TabMessage,
} from "./protocol";
import { newTabId } from "./tabId";
import { startTicker } from "./ticker";
import { Vehicle, type LegView } from "./vehicle";
import { applyItem, applyOrder, IDLE, orderIdOf, workFromHello, workFromOffer, type Work } from "./work";

const GPS_ACCURACY_M = 5;
/** An item that waited longer than this is a late one (CONTRACTS.md §4.3). */
const BACKLOG_AFTER_MS = 1000;
/** With no answer for this long, the connection is treated as dead even if the browser says it is open. */
const SILENCE_LIMIT_MS = 8000;
const MAX_RETRY_MS = 8000;
const MAX_NOTICES = 3;
/** Good news closes by itself, so it never pushes an offer down the screen. Errors stay until closed. */
const INFO_NOTICE_MS = 6000;
export const REPLACED_TEXT = "This driver was taken over in another tab.";
/** How long our clock runs on without news, in real time; the dispatcher page uses the same. */
const MAX_CLOCK_LEAD_MS = 5000;
const NO_DRIVER_TEXT = "This driver does not exist any more.";
const RESET_TEXT = "The simulation was started again, so this driver is free. Take over again to continue.";
const BACK_TO_SIM_TEXT = "The server gave this driver back to the simulator. Take over again to continue.";

export type Connection = "loading" | "online" | "offline" | "replaced" | "unknown_driver" | "no_storage";
/** none → requested (button pressed) → held (this tab is the GPS source) → releasing (until the server confirms) → none */
export type Control = "none" | "requested" | "held" | "releasing";

export interface Notice {
  id: number;
  kind: "info" | "error";
  text: string;
}

export interface SessionState {
  connection: Connection;
  control: Control;
  driver: Driver | null;
  work: Work;
  leg: LegView | null;
  pickup_distance_m: number | null;
  has_position: boolean;
  /** The simulated clock stands still, so the vehicle does too. */
  paused: boolean;
  /** Updates on this device that the server has not confirmed yet. */
  waiting: number;
  /** How many of those are not GPS points. */
  waiting_steps: number;
  notices: Notice[];
}

export interface SessionOptions {
  httpBase?: string;
  wsBase?: string;
  tickMs?: number;
  firstRetryMs?: number;
}

const INITIAL_STATE: SessionState = {
  connection: "loading",
  control: "none",
  driver: null,
  work: IDLE,
  leg: null,
  pickup_distance_m: null,
  has_position: false,
  paused: false,
  waiting: 0,
  waiting_steps: 0,
  notices: [],
};

const ITEM_NAMES: Record<QueuedItem["kind"], string> = {
  gps: "GPS point",
  accept: "Accept",
  reject: "Reject",
  picked_up: "Picked up",
  delivered: "Delivered",
  voice_note: "Voice note",
};

/** The steps and notes in a list of items, in words. GPS points are left out: the driver did not make them. */
function describeSteps(records: readonly QueuedRecord[]): string {
  return records
    .flatMap(({ item }) => {
      if (item.kind === "gps") return [];
      return item.kind === "voice_note" ? `note "${item.text}"` : `${ITEM_NAMES[item.kind]} ${item.order_id}`;
    })
    .join(", ");
}

function defaultWsBase(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
}

export class DriverSession {
  private state = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly httpBase: string;
  private readonly wsBase: string;
  private readonly tickMs: number;
  private readonly firstRetryMs: number;
  private readonly vehicle: Vehicle;
  private readonly tabId = newTabId();

  private outbox: Outbox | null = null;
  private socket: WebSocket | null = null;
  private connection: Connection = "loading";
  private control: Control = "none";
  private driver: Driver | null = null;
  private serverWork: Work = IDLE;
  private notices: Notice[] = [];
  private nextNoticeId = 1;

  private stopped = false;
  private stopTicker = () => {};
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryCount = 0;
  private lastHeardAt = 0;
  /** Highest seq written to the current socket. Back to 0 on every new connection, so unacked items go again. */
  private sentUpTo = 0;
  /** Last seq that was waiting when we reconnected; its ack means the backlog is sent. */
  private backlogEnd: { seq: number; count: number } | null = null;
  private acting = false;
  /** Queue writes and server messages run one after another, so they can never overtake each other. */
  private chain: Promise<unknown> = Promise.resolve();

  private clock = { simMs: 0, realMs: 0, speed: 1, paused: false };
  private lastSimMs = 0;

  constructor(
    readonly driverId: string,
    options: SessionOptions = {},
  ) {
    this.httpBase = options.httpBase ?? "";
    this.wsBase = options.wsBase ?? defaultWsBase();
    this.tickMs = options.tickMs ?? 1000;
    this.firstRetryMs = options.firstRetryMs ?? 500;
    this.vehicle = new Vehicle(
      (from, to) => fetchRoute(this.httpBase, from, to),
      () => this.publish(),
    );
  }

  // --- for React -------------------------------------------------------------------------------

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  // --- life of the page ------------------------------------------------------------------------

  async start(): Promise<void> {
    let outbox: Outbox;
    try {
      outbox = await Outbox.open(this.driverId, this.tabId);
    } catch {
      this.setConnection("no_storage");
      return;
    }
    // React StrictMode starts and stops a first copy at once; that copy must not open a socket.
    if (this.stopped) {
      outbox.close();
      return;
    }
    this.outbox = outbox;
    window.addEventListener("offline", this.onBrowserOffline);
    window.addEventListener("online", this.onBrowserOnline);
    this.stopTicker = startTicker(() => this.tick(), this.tickMs);
    await this.connect();
  }

  /** Leaves without releasing the driver: closing a tab counts as a lost connection. */
  stop(): void {
    this.stopped = true;
    this.stopTicker();
    clearTimeout(this.retryTimer);
    window.removeEventListener("offline", this.onBrowserOffline);
    window.removeEventListener("online", this.onBrowserOnline);
    this.dropSocket();
    void this.chain.then(() => this.outbox?.close());
  }

  // --- what the driver can do ------------------------------------------------------------------

  /** Opens a new connection first: its hello brings the position and clock of right now. */
  takeOver(): void {
    if (this.control !== "none") return;
    this.control = "requested";
    this.notices = [];
    this.connection = "loading";
    this.reconnectNow();
  }

  /** The server gets everything still in the queue before the driver goes back to the simulator. */
  release(): void {
    if (this.control !== "held" || this.connection !== "online") return;
    this.control = "releasing";
    this.publish();
    void this.serial(async () => this.sendRelease());
  }

  async accept(): Promise<void> {
    const work = this.work;
    if (work.phase !== "offered") return;
    if (Date.now() >= Date.parse(work.expires_at)) {
      this.notify("error", "The time to accept this order is over.");
      return;
    }
    await this.takeStep({ kind: "accept", order_id: work.job.order_id });
  }

  async reject(): Promise<void> {
    const orderId = orderIdOf(this.work);
    if (orderId) await this.takeStep({ kind: "reject", order_id: orderId });
  }

  async pickedUp(): Promise<void> {
    const orderId = orderIdOf(this.work);
    if (orderId) await this.takeStep({ kind: "picked_up", order_id: orderId });
  }

  async delivered(): Promise<void> {
    const orderId = orderIdOf(this.work);
    if (!orderId) return;
    const distance_m = Math.round(this.vehicle.trip?.distance_m ?? 0);
    await this.takeStep({ kind: "delivered", order_id: orderId, distance_m });
  }

  /** Returns true once the note is safe in the queue. */
  async sendVoiceNote(text: string): Promise<boolean> {
    const note = text.trim();
    if (this.control !== "held" || note.length < 1 || note.length > MAX_NOTE_LENGTH) return false;
    return this.enqueue({ kind: "voice_note", text: note });
  }

  dismissNotice(id: number): void {
    this.notices = this.notices.filter((notice) => notice.id !== id);
    this.publish();
  }

  reconnectNow = (): void => {
    if (this.stopped || !this.outbox || this.connection === "replaced") return;
    this.retryCount = 0;
    clearTimeout(this.retryTimer);
    this.dropSocket();
    void this.connect();
  };

  // --- connection ------------------------------------------------------------------------------

  private async connect(): Promise<void> {
    this.publish();
    if (!this.driver && !(await this.findDriver())) return;
    if (this.stopped || this.socket) return;
    const socket = new WebSocket(`${this.wsBase}/ws/driver/${this.driverId}`);
    this.socket = socket;
    this.lastHeardAt = Date.now();
    socket.onmessage = (event) => {
      this.lastHeardAt = Date.now();
      void this.serial(async () => {
        if (socket === this.socket) await this.receive(event.data);
      });
    };
    socket.onclose = (event) => {
      if (socket !== this.socket) return;
      if (event.code === REPLACED_CLOSE_CODE) void this.serial(() => this.onReplaced(REPLACED_TEXT));
      else if (event.code === UNKNOWN_DRIVER_CLOSE_CODE) void this.serial(() => this.onUnknownDriver());
      else this.onLost();
    };
  }

  /** Checks that the driver exists, because a refused WebSocket does not say why. */
  private async findDriver(): Promise<boolean> {
    try {
      const driver = await fetchDriver(this.httpBase, this.driverId);
      if (this.stopped) return false;
      if (!driver) {
        this.setConnection("unknown_driver");
        return false;
      }
      this.driver = driver;
      return true;
    } catch {
      if (!this.stopped) this.onLost();
      return false;
    }
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private onLost(): void {
    this.dropSocket();
    clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_RETRY_MS, this.firstRetryMs * 2 ** this.retryCount);
    this.retryCount += 1;
    this.retryTimer = setTimeout(() => void this.connect(), delay);
    this.setConnection("offline");
  }

  /** The browser's offline mode can leave an open socket looking alive, so close it ourselves. */
  private onBrowserOffline = (): void => {
    if (this.connection !== "replaced" && this.connection !== "unknown_driver") this.onLost();
  };

  private onBrowserOnline = (): void => {
    if (this.connection === "offline") this.reconnectNow();
  };

  /** Another tab is in charge: stop, stay disconnected, and send nothing more. */
  private async onReplaced(message: string): Promise<void> {
    if (this.connection === "replaced") return; // the message and the close code both say it
    this.dropSocket();
    clearTimeout(this.retryTimer);
    this.connection = "replaced";
    await this.stopDriving(message);
  }

  private async onUnknownDriver(): Promise<void> {
    this.dropSocket();
    clearTimeout(this.retryTimer);
    if (this.control !== "none") await this.stopDriving(NO_DRIVER_TEXT);
    this.setConnection("unknown_driver");
  }

  /** Ends control without a release from us. What was still queued is given up, and the driver is told. */
  private async stopDriving(reason: string): Promise<void> {
    this.control = "none";
    this.backlogEnd = null;
    this.notify("error", reason);
    const unsent = describeSteps(await this.outbox!.abandon());
    if (unsent) this.notify("error", `Not confirmed by the server: ${unsent}.`);
  }

  private closeIfSilent(): void {
    if (!this.socket) return;
    const inFlight = this.items.some((record) => record.seq <= this.sentUpTo);
    const waitingForServer = this.connection !== "online" || this.control === "releasing" || this.control === "requested" || inFlight;
    if (waitingForServer && Date.now() - this.lastHeardAt > SILENCE_LIMIT_MS) this.onLost();
  }

  // --- messages from the server ----------------------------------------------------------------

  private async receive(data: unknown): Promise<void> {
    let message: ServerMessage;
    try {
      message = JSON.parse(String(data));
    } catch {
      return; // not JSON: nothing we can use
    }
    switch (message.type) {
      case "hello":
        await this.onHello(message);
        break;
      case "ack":
        await this.onAck(message);
        break;
      case "offer":
        this.serverWork = workFromOffer(message);
        break;
      case "offer_closed":
        this.onOfferClosed(message.order_id, message.result);
        break;
      case "order":
        this.serverWork = applyOrder(this.serverWork, message.order);
        break;
      case "replaced":
        await this.onReplaced(message.message);
        break;
      case "control":
        await this.onControl(message.controller, message.last_seq);
        break;
      case "clock":
        this.setClock(message);
        break;
      case "error":
        // The driver still has an order, so go on driving it.
        if (message.code === "order_active" && this.control === "releasing") this.control = "held";
        this.notify("error", message.message ?? `The server reported a problem: ${message.code}`);
        break;
    }
    this.publish();
  }

  /**
   * The server's view replaces ours. Steps still in the queue are then shown on top of it.
   * Comes on every connection, and also on an open one after a reset.
   */
  private async onHello(hello: HelloMessage): Promise<void> {
    const socket = this.socket;
    const outbox = this.outbox!;
    const sameRun = outbox.runId === hello.run_id;
    await outbox.startRun(hello.run_id);
    if (socket !== this.socket) return; // the connection died while we were using the queue
    this.driver = hello.driver;
    this.serverWork = workFromHello(hello);
    this.setClock(hello);
    this.sentUpTo = 0;
    this.retryCount = 0;
    // Before the queue is synced: last_seq counts the other tab's items, so it says nothing about ours.
    if (this.driving && hello.active_tab !== null && hello.active_tab !== this.tabId) {
      await this.onReplaced(REPLACED_TEXT);
      return;
    }
    this.connection = "online";
    if (this.driving && !sameRun) await this.stopDriving(RESET_TEXT);
    else if (this.driving) await this.onControl(hello.driver.controller, hello.last_seq);
    if (this.control === "requested") await outbox.adoptFrom(hello.active_tab);
    await outbox.syncWithServer(hello.last_seq);
    if (socket !== this.socket) return;
    this.resumeControl(hello);
    this.pump();
  }

  private resumeControl(hello: HelloMessage): void {
    if (this.control === "none") return;
    if (this.control === "requested") this.placeVehicle(hello);
    // Sent again after a reconnect too, so a restarted server knows which tab is the active one.
    this.send({ type: "takeover", tab_id: this.tabId });
    if (this.control === "requested") return; // driving starts when the server answers with its last_seq
    this.noteBacklog();
    this.sendRelease();
  }

  private noteBacklog(): void {
    const last = this.items.at(-1);
    this.backlogEnd = last ? { seq: last.seq, count: this.items.length } : null;
  }

  /** The server says who drives now, in `control` or in a hello. */
  private async onControl(controller: Controller, lastSeq: number): Promise<void> {
    if (this.driver) this.driver = { ...this.driver, controller };
    if (controller === "human" && this.control === "requested") {
      // The tab before us may have sent items after our hello; their numbers are used up.
      await this.outbox!.syncWithServer(lastSeq);
      this.control = "held";
      this.noteBacklog();
      this.pump();
    }
    if (controller === "human" || !this.driving) return;
    if (this.control === "releasing" && this.items.length === 0) {
      this.control = "none";
      this.backlogEnd = null;
      this.notify("info", "Released. The simulator is driving again.");
      return;
    }
    await this.stopDriving(BACK_TO_SIM_TEXT);
  }

  private setClock({ sim_now, speed, paused }: ClockState): void {
    this.clock = { simMs: Date.parse(sim_now), realMs: Date.now(), speed, paused };
    // Far ahead of the server, for example after the laptop slept: it would drop every point, so go back.
    if (this.lastSimMs - this.clock.simMs > MAX_CLOCK_LEAD_MS * speed) this.lastSimMs = this.clock.simMs;
  }

  private placeVehicle(hello: HelloMessage): void {
    this.vehicle.placeAt(hello.driver.loc, this.outbox!.trip);
    this.lastSimMs = hello.driver.sim_ts ? Date.parse(hello.driver.sim_ts) : 0;
    if (hello.driver.controller !== "human") return;
    // The page was reloaded with points still queued: the newest one is where the driver really is.
    const lastGps = this.items.filter((record) => record.item.kind === "gps").at(-1);
    if (lastGps?.item.kind !== "gps") return;
    this.vehicle.position = { lat: lastGps.item.lat, lng: lastGps.item.lng };
    this.lastSimMs = Math.max(this.lastSimMs, Date.parse(lastGps.sim_ts));
  }

  private async onAck(ack: AckMessage): Promise<void> {
    const record = this.items.find((r) => r.seq === ack.seq);
    if (!record) return;
    if (ack.result === "rejected") this.onRejected(record, ack);
    else this.serverWork = applyItem(this.serverWork, record.item);
    await this.outbox!.remove(ack.seq);
    if (record.item.kind === "voice_note" && ack.result !== "rejected") this.notify("info", "Voice note sent.");
    if (this.backlogEnd && ack.seq >= this.backlogEnd.seq) {
      const { count } = this.backlogEnd;
      this.backlogEnd = null;
      this.notify("info", `Back online. ${count} waiting ${count === 1 ? "update was" : "updates were"} sent.`);
    }
    this.sendRelease();
  }

  private onRejected({ item }: QueuedRecord, ack: AckMessage): void {
    const reason = ack.error?.message ?? "The server refused it.";
    this.notify("error", `${ITEM_NAMES[item.kind]} was refused. ${reason}`);
    // A refused answer means the offer is gone.
    if (item.kind === "accept" || item.kind === "reject") this.closeOffer(item.order_id);
  }

  private onOfferClosed(orderId: string, result: "expired" | "cancelled"): void {
    if (!this.closeOffer(orderId)) return;
    const reason = result === "expired" ? "was not answered in time" : "was cancelled by the dispatcher";
    this.notify("info", `Order ${orderId} ${reason}.`);
  }

  private closeOffer(orderId: string): boolean {
    if (this.serverWork.phase !== "offered" || this.serverWork.job.order_id !== orderId) return false;
    this.serverWork = IDLE;
    return true;
  }

  // --- sending ---------------------------------------------------------------------------------

  /** True while this tab is the one in charge, also when offline. */
  private get driving(): boolean {
    return this.control === "held" || this.control === "releasing";
  }

  private get items(): readonly QueuedRecord[] {
    return this.outbox?.items ?? [];
  }

  /** What the server last said, plus the driver's own steps that are still in the queue. */
  private get work(): Work {
    return this.items.reduce((work, record) => applyItem(work, record.item), this.serverWork);
  }

  private async takeStep(item: QueuedItem): Promise<void> {
    if (this.acting || this.control !== "held" || applyItem(this.work, item) === this.work) return;
    this.acting = true; // a double tap must not queue the step twice
    try {
      await this.enqueue(item);
    } finally {
      this.acting = false;
    }
  }

  private async enqueue(item: QueuedItem): Promise<boolean> {
    const sim_ts = new Date(this.nextSimMs()).toISOString();
    const created_offline = this.connection !== "online";
    const trip = this.vehicle.trip;
    const runId = this.outbox!.runId;
    let stored = false;
    await this.serial(async () => {
      // A message handled just before this one may have ended our control or the run.
      if (!this.driving || this.outbox!.runId !== runId) return;
      await this.outbox!.add({ item, sim_ts, created_offline }, trip);
      stored = true;
      this.pump();
      this.publish();
    });
    return stored;
  }

  /** Writes every item this connection has not carried yet, lowest seq first. */
  private pump(): void {
    if (this.connection !== "online" || !this.driving) return;
    // Nothing was in flight, so the wait for an answer starts now.
    if (!this.items.some((record) => record.seq <= this.sentUpTo)) this.lastHeardAt = Date.now();
    for (const record of this.items) {
      if (record.seq <= this.sentUpTo) continue;
      const sent_at = Date.now();
      const { seq, sim_ts, item } = record;
      const backlog = record.created_offline || sent_at - record.queued_at > BACKLOG_AFTER_MS;
      if (!this.send({ type: "queued", seq, sent_at, sim_ts, backlog, item })) return;
      this.sentUpTo = seq;
    }
  }

  private send(message: TabMessage): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /**
   * Asks for the release once the queue is empty. We stay in "releasing" until the server says "sim",
   * and a reconnect comes back here, so a lost message is sent again.
   */
  private sendRelease(): void {
    if (this.control !== "releasing" || this.connection !== "online" || this.items.length > 0) return;
    this.lastHeardAt = Date.now();
    this.send({ type: "release" });
  }

  /** Runs `job` after everything queued before it. Returns false if it failed. */
  private serial(job: () => Promise<void>): Promise<boolean> {
    const result = this.chain.then(job).then(
      () => true,
      () => {
        this.notify("error", "This page could not save or read an update. Check the free storage, then reload.");
        return false;
      },
    );
    this.chain = result;
    return result;
  }

  // --- GPS -------------------------------------------------------------------------------------

  private tick(): void {
    this.closeIfSilent();
    if (this.control !== "held" || !this.vehicle.position) return;
    const before = this.lastSimMs;
    const now = this.nextSimMs();
    if (before > 0) this.vehicle.advance((now - before) / 1000);
    void this.enqueue({ kind: "gps", ...this.vehicle.position, accuracy_m: GPS_ACCURACY_M });
  }

  /** The simulated time now. Goes back only in `setClock`, so our own points stay in time order. */
  private nextSimMs(): number {
    const { simMs, realMs, speed, paused } = this.clock;
    const elapsed = Date.now() - realMs;
    // Online, silence means that the simulator stands still. Offline nobody can tell us, so our clock runs on.
    const counted = this.connection === "online" ? Math.min(elapsed, MAX_CLOCK_LEAD_MS) : elapsed;
    const sinceUpdate = paused ? 0 : counted * speed;
    this.lastSimMs = Math.max(this.lastSimMs, simMs + sinceUpdate);
    return this.lastSimMs;
  }

  // --- state for the page ----------------------------------------------------------------------

  private setConnection(connection: Connection): void {
    this.connection = connection;
    this.publish();
  }

  private notify(kind: Notice["kind"], text: string): void {
    const others = this.notices.filter((notice) => notice.text !== text);
    const id = this.nextNoticeId++;
    this.notices = [...others, { id, kind, text }].slice(-MAX_NOTICES);
    if (kind === "info") setTimeout(() => this.dismissNotice(id), INFO_NOTICE_MS);
    this.publish();
  }

  private publish(): void {
    const work = this.work;
    if (this.control === "held") this.vehicle.setWork(work);
    this.state = {
      connection: this.connection,
      control: this.control,
      driver: this.driver,
      work,
      leg: this.control === "held" ? this.vehicle.leg : null,
      pickup_distance_m: this.vehicle.pickupDistanceM,
      has_position: this.vehicle.position !== null,
      paused: this.clock.paused,
      waiting: this.items.length,
      waiting_steps: this.items.filter((record) => record.item.kind !== "gps").length,
      notices: this.notices,
    };
    this.listeners.forEach((listener) => listener());
  }
}
