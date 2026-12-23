import { useCallback, useEffect, useState } from "react";
import type { DispatchMessage, Order } from "../contract";
import { DispatchSocket, type ConnectionStatus } from "./dispatchSocket";
import { Fleet, type DriverSummary, type FleetCounts } from "./fleet";
import { LatencyHistogram, RollingLatency, type LatencyStats } from "./latency";
import { isStopped, simNowMs } from "./simClock";

const REFRESH_MS = 500;

/** The numbers React shows. Marker movement is not here: the map reads `fleet` directly on every frame. */
export interface FeedView {
  status: ConnectionStatus;
  hasSnapshot: boolean;
  counts: FleetCounts;
  drivers: DriverSummary[];
  orders: Order[];
  /** Real time of this view, for the offer countdown. */
  nowMs: number;
  latency: LatencyStats;
  clock: { simMs: number; speed: number; paused: boolean; stopped: boolean } | null;
  serverError: string | null;
}

class DispatchFeed {
  private rolling = new RollingLatency();
  private total = new LatencyHistogram();
  private status: ConnectionStatus = "connecting";
  private serverError: string | null = null;
  readonly fleet = new Fleet((ms, nowMs) => {
    this.rolling.add(ms, nowMs);
    this.total.add(ms);
  });

  /** `onChange` runs when the page must not wait for the next tick. Returns the function that stops it. */
  start(onChange: () => void): () => void {
    window.__fleetLatency = { read: () => this.total.stats(), reset: () => this.total.reset() };
    const socket = new DispatchSocket({
      lastEventId: () => this.fleet.lastEventId,
      onMessage: (message) => {
        this.receive(message);
        if (message.type === "event" || message.type === "snapshot") onChange();
      },
      onStatus: (status) => {
        this.status = status;
        onChange();
      },
    });
    socket.start();
    return () => {
      socket.stop();
      delete window.__fleetLatency;
    };
  }

  view(): FeedView {
    const now = Date.now();
    const { clock } = this.fleet;
    return {
      status: this.status,
      hasSnapshot: this.fleet.hasSnapshot,
      counts: this.fleet.counts(now),
      drivers: this.fleet.places(now),
      orders: this.fleet.orders.all(),
      nowMs: now,
      latency: this.rolling.stats(now),
      clock: clock && {
        simMs: simNowMs(clock, now),
        speed: clock.speed,
        paused: clock.paused,
        stopped: isStopped(clock, now),
      },
      serverError: this.serverError,
    };
  }

  private receive(message: DispatchMessage): void {
    if (message.type === "error") this.serverError = message.message ?? message.code;
    if (message.type === "snapshot") this.serverError = null;
    this.fleet.apply(message, Date.now());
  }
}

export function useDispatchFeed(): { fleet: Fleet; view: FeedView; addOrder: (order: Order) => void } {
  const [feed] = useState(() => new DispatchFeed());
  const [view, setView] = useState(() => feed.view());

  useEffect(() => {
    const refresh = () => setView(feed.view());
    const stop = feed.start(refresh);
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [feed]);

  const addOrder = useCallback(
    (order: Order) => {
      feed.fleet.orders.addIfMissing(order);
      setView(feed.view());
    },
    [feed],
  );

  return { fleet: feed.fleet, view, addOrder };
}
