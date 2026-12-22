import type { ClockState, DispatchMessage, Driver, DriverLocation, DriverStatus } from "../contract";
import { isMoving, moveTo, positionAt, type Motion } from "./motion";
import { readClock, type SimClock } from "./simClock";

/** CONTRACTS.md §0: a driver is online if its last GPS point is at most 10 real seconds old. */
export const OFFLINE_AFTER_MS = 10_000;
/**
 * The server says something at least every 5 s. When it is silent for longer, the link is the problem,
 * not the drivers, so that extra silence is not counted against them.
 */
const SERVER_QUIET_MS = 6000;

interface DriverState {
  id: string;
  status: DriverStatus;
  motion: Motion | null;
  lastSentAt: number | null;
  lastSeenMs: number | null;
}

export interface FleetCounts {
  total: number;
  online: number;
  offline: number;
  /** Online drivers by status, so the three add up to `online`. */
  free: number;
  offered: number;
  busy: number;
}

export interface DriverFeatures {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: { id: string; status: DriverStatus; online: boolean };
  }[];
}

const parseSim = (value: string | null): number | null => {
  const ms = value === null ? NaN : Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

/** What the page knows, built only from /ws/dispatch messages. Time is always passed in, so it is testable. */
export class Fleet {
  /** Highest event applied; sent as `last_event_id` on reconnect. Null until the server gives one. */
  lastEventId: number | null = null;
  clock: SimClock | null = null;
  hasSnapshot = false;
  private drivers = new Map<string, DriverState>();
  private lastMessageMs = 0;
  private pausedAtMs: number | null = null;

  constructor(private onLatency: (ms: number, nowMs: number) => void = () => {}) {}

  apply(message: DispatchMessage, nowMs: number): void {
    this.lastMessageMs = nowMs; // a `ping` does only this
    switch (message.type) {
      case "hello":
      case "clock":
        return this.applyClock(message, nowMs);
      case "snapshot":
        return this.applySnapshot(message.drivers, message.last_event_id, nowMs);
      case "locations":
        return message.drivers.forEach((point) => this.applyPoint(point, nowMs));
      case "event":
        this.lastEventId = Math.max(this.lastEventId ?? 0, message.event_id);
    }
  }

  counts(nowMs: number): FleetCounts {
    const counts: FleetCounts = { total: 0, online: 0, offline: 0, free: 0, offered: 0, busy: 0 };
    for (const driver of this.drivers.values()) {
      counts.total += 1;
      if (this.isOnline(driver, nowMs)) {
        counts.online += 1;
        counts[driver.status] += 1;
      } else {
        counts.offline += 1;
      }
    }
    return counts;
  }

  anyMoving(nowMs: number): boolean {
    for (const { motion } of this.drivers.values()) if (motion && isMoving(motion, nowMs)) return true;
    return false;
  }

  /** Every driver where it should be drawn right now, as GeoJSON for the map. */
  features(nowMs: number): DriverFeatures {
    const features: DriverFeatures["features"] = [];
    for (const driver of this.drivers.values()) {
      if (!driver.motion) continue;
      const { lat, lng } = positionAt(driver.motion, nowMs);
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: { id: driver.id, status: driver.status, online: this.isOnline(driver, nowMs) },
      });
    }
    return { type: "FeatureCollection", features };
  }

  private isOnline(driver: DriverState, nowMs: number): boolean {
    if (driver.lastSeenMs === null) return false;
    const reference = Math.min(nowMs, this.lastMessageMs + SERVER_QUIET_MS, this.pausedAtMs ?? Infinity);
    return reference - driver.lastSeenMs <= OFFLINE_AFTER_MS;
  }

  private applyClock(state: ClockState, nowMs: number): void {
    this.clock = readClock(state, nowMs) ?? this.clock;
    if (state.paused) {
      this.pausedAtMs ??= nowMs;
    } else if (this.pausedAtMs !== null) {
      this.forgivePause(nowMs - this.pausedAtMs, nowMs);
      this.pausedAtMs = null;
    }
  }

  /** Time spent paused does not count as silence. */
  private forgivePause(pausedForMs: number, nowMs: number): void {
    for (const driver of this.drivers.values()) {
      if (driver.lastSeenMs !== null) driver.lastSeenMs = Math.min(nowMs, driver.lastSeenMs + pausedForMs);
    }
  }

  /** The snapshot always wins and replaces everything, even with a lower event ID. */
  private applySnapshot(drivers: Driver[], lastEventId: number, nowMs: number): void {
    const previous = this.drivers;
    this.drivers = new Map();
    for (const { id, status, loc, sim_ts, online } of drivers) {
      const before = previous.get(id);
      this.drivers.set(id, {
        id,
        status,
        // Kept from before only so a quick reconnect continues the movement instead of twitching.
        motion: loc && moveTo(before?.motion ?? null, loc, parseSim(sim_ts), nowMs),
        lastSentAt: before?.lastSentAt ?? null,
        lastSeenMs: online ? nowMs : null,
      });
    }
    this.lastEventId = lastEventId;
    this.hasSnapshot = true;
  }

  private applyPoint(point: DriverLocation, nowMs: number): void {
    const driver = this.drivers.get(point.id);
    if (!driver) return; // every driver comes in a snapshot first
    driver.status = point.status;
    // The same point can come again when only the status changed; it is not a new GPS update.
    if (point.sent_at === driver.lastSentAt) return;
    driver.lastSentAt = point.sent_at;
    driver.lastSeenMs = nowMs;
    driver.motion = moveTo(driver.motion, point, parseSim(point.sim_ts), nowMs);
    if (!point.backlog) this.onLatency(nowMs - point.sent_at, nowMs);
  }
}
