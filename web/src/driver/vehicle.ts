/** The simulated vehicle of a taken-over driver: where it is, which road leg it drives, how far it drove. */
import type { LatLng } from "../contract";
import type { Route } from "./api";
import { distanceM, PathWalker } from "./movement";
import type { Trip } from "./outbox";
import { IDLE, orderIdOf, type Job, type Work } from "./work";

/** /api/route gives no speeds, so the vehicle drives at one average city speed. */
export const AVERAGE_SPEED_KMH = 25;
const AVERAGE_SPEED_MPS = AVERAGE_SPEED_KMH / 3.6;
const ROUTE_RETRY_MS = 5000;
/** This close to the pickup, the route loaded earlier from the pickup point still fits. */
const AT_PICKUP_M = 100;

type LegName = "to_pickup" | "pickup_to_dropoff" | "here_to_dropoff";
type FetchRoute = (from: LatLng, to: LatLng) => Promise<Route>;

export interface LegView {
  state: "loading" | "failed" | "driving" | "arrived";
  remaining_m: number;
  progress: number;
}

export class Vehicle {
  position: LatLng | null = null;
  trip: Trip | null = null;
  private work: Work = IDLE;
  private walker: PathWalker | null = null;
  private legDistanceM = 0;
  private routes = new Map<LegName, Route>();
  private loading = new Set<LegName>();
  private retryAt = new Map<LegName, number>();

  constructor(
    private readonly fetchRoute: FetchRoute,
    private readonly onChange: () => void,
  ) {}

  /** Puts the vehicle down at a known point, with no leg started yet. */
  placeAt(position: LatLng | null, trip: Trip | null): void {
    this.position = position;
    this.trip = trip;
    this.work = IDLE;
    this.walker = null;
    this.forgetRoutes();
  }

  setWork(work: Work): void {
    const newOrder = orderIdOf(work) !== orderIdOf(this.work);
    const newPhase = newOrder || work.phase !== this.work.phase;
    this.work = work;
    if (newOrder) this.forgetRoutes();
    if (newPhase) this.walker = null;
    if (work.phase !== "idle") {
      // A new offer always starts at zero, even if the same order was offered before.
      const sameTrip = this.trip?.order_id === work.job.order_id && !(newPhase && work.phase === "offered");
      if (!sameTrip) this.trip = { order_id: work.job.order_id, distance_m: 0 };
    }
    if (newPhase) this.prepare();
  }

  /** Moves by elapsed simulated time, so a slow background timer does not slow the vehicle. */
  advance(simSeconds: number): void {
    this.prepare();
    if (!this.walker || !this.trip) return;
    const before = this.walker.progress;
    this.position = this.walker.advance(simSeconds * AVERAGE_SPEED_MPS);
    const driven = (this.walker.progress - before) * this.legDistanceM;
    this.trip = { ...this.trip, distance_m: this.trip.distance_m + driven };
  }

  /** Progress on the current leg, or null when there is nothing to drive to. */
  get leg(): LegView | null {
    if (this.work.phase !== "to_pickup" && this.work.phase !== "to_dropoff") return null;
    if (!this.walker) {
      return { state: this.retryAt.size > 0 ? "failed" : "loading", remaining_m: 0, progress: 0 };
    }
    const { progress } = this.walker;
    const remaining_m = (1 - progress) * this.legDistanceM;
    return { state: progress >= 1 ? "arrived" : "driving", remaining_m, progress };
  }

  /** Road distance to the pickup, known once the route is loaded. Shown on the offer. */
  get pickupDistanceM(): number | null {
    return this.routes.get("to_pickup")?.distance_m ?? null;
  }

  private forgetRoutes(): void {
    this.routes = new Map();
    this.loading = new Set();
    this.retryAt = new Map();
  }

  /** Loads the routes this phase needs and starts driving when one is ready. Safe to call again. */
  private prepare(): void {
    if (!this.position || this.work.phase === "idle" || this.walker) return;
    const { phase, job } = this.work;
    if (phase === "to_dropoff") {
      this.start(this.dropoffRoute(job, this.position), job.dropoff);
      return;
    }
    // Both legs are loaded early, so the vehicle can keep driving if the phone goes offline.
    this.load("to_pickup", this.position, job.pickup);
    this.load("pickup_to_dropoff", job.pickup, job.dropoff);
    if (phase === "to_pickup") this.start(this.routes.get("to_pickup"), job.pickup);
  }

  private dropoffRoute(job: Job, position: LatLng): Route | undefined {
    const early = this.routes.get("pickup_to_dropoff");
    if (early && distanceM(position, job.pickup) <= AT_PICKUP_M) return early;
    this.load("here_to_dropoff", position, job.dropoff);
    return this.routes.get("here_to_dropoff") ?? (this.retryAt.has("here_to_dropoff") ? early : undefined);
  }

  private start(route: Route | undefined, target: LatLng): void {
    if (!route || !this.position) return;
    const road = route.line.coordinates.map(([lng, lat]) => ({ lat, lng }));
    // The road line starts and ends at the nearest crossings; join both ends so the vehicle never jumps.
    this.walker = new PathWalker([this.position, ...road, target]);
    this.legDistanceM = route.distance_m;
  }

  private load(name: LegName, from: LatLng, to: LatLng): void {
    if (this.routes.has(name) || this.loading.has(name)) return;
    if (Date.now() < (this.retryAt.get(name) ?? 0)) return;
    const { routes, loading, retryAt } = this;
    loading.add(name);
    this.fetchRoute(from, to)
      .then((route) => {
        routes.set(name, route);
        retryAt.delete(name);
      })
      .catch(() => retryAt.set(name, Date.now() + ROUTE_RETRY_MS))
      .finally(() => {
        loading.delete(name);
        if (routes !== this.routes) return; // the driver has another order by now
        this.prepare();
        this.onChange();
      });
  }
}
