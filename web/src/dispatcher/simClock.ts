import type { ClockState } from "../contract";

/** CONTRACTS.md §4.2: with no `clock` message for 5 real seconds the simulator has stopped. */
export const CLOCK_STALE_MS = 5000;

export interface SimClock {
  simMs: number;
  speed: number;
  paused: boolean;
  receivedMs: number;
}

/** Returns null when the time in the message cannot be read. */
export function readClock(state: ClockState, nowMs: number): SimClock | null {
  const simMs = Date.parse(state.sim_now);
  if (Number.isNaN(simMs)) return null;
  return { simMs, speed: state.speed, paused: state.paused, receivedMs: nowMs };
}

/** Moves on at `speed`× after each message, but never past the moment the clock counts as stopped. */
export function simNowMs(clock: SimClock, nowMs: number): number {
  if (clock.paused) return clock.simMs;
  const elapsed = Math.min(Math.max(0, nowMs - clock.receivedMs), CLOCK_STALE_MS);
  return clock.simMs + elapsed * clock.speed;
}

export function isStopped(clock: SimClock, nowMs: number): boolean {
  return !clock.paused && nowMs - clock.receivedMs > CLOCK_STALE_MS;
}

// The fleet is in Chennai, so times are shown in its time zone wherever the browser is.
const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
});
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  weekday: "short",
  day: "numeric",
  month: "short",
});

export const formatSimTime = (ms: number): string => timeFormat.format(ms);
export const formatSimClock = (ms: number): string => clockFormat.format(ms);
export const formatSimDate = (ms: number): string => dateFormat.format(ms);
