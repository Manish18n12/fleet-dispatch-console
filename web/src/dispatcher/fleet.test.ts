import { describe, expect, it, vi } from "vitest";
import type { DispatchMessage, Driver, DriverLocation } from "../contract";
import { order } from "./testing/orders";
import { Fleet } from "./fleet";

const driver = (id: string, more: Partial<Driver> = {}): Driver => ({
  id, name: id, status: "free", controller: "sim", online: true, loc: { lat: 13, lng: 80.25 },
  sim_ts: "2026-12-23T09:00:00+05:30", zone_id: "Z-SOUTH", current_order_id: null, ...more,
});
const snapshot = (last_event_id: number, drivers: Driver[]): DispatchMessage => ({
  type: "snapshot", last_event_id, drivers, orders: [], incidents: [],
});
const locations = (...points: (Partial<DriverLocation> & { id: string })[]): DispatchMessage => ({
  type: "locations",
  server_sent_at: 0,
  drivers: points.map((point) => ({
    lat: 13.0005, lng: 80.25, sim_ts: "2026-12-23T09:00:10+05:30", sent_at: 1, backlog: false,
    ...point,
  })),
});
const event = (event_id: number): DispatchMessage => ({
  type: "event", event_id, event_type: "order.created", sim_ts: null, payload: {},
});
/** How a driver's status changes now: through an order event, never through a position. */
const orderEvent = (event_id: number, event_type: string, driver_id: string): DispatchMessage => ({
  type: "event", event_id, event_type, sim_ts: null, payload: order({ driver_id, status: "assigned" }),
});
const clock = (paused: boolean): DispatchMessage => ({
  type: "clock", sim_now: "2026-12-23T09:00:00+05:30", speed: 10, paused,
});
const online = (fleet: Fleet, now: number) => fleet.counts(now).online;

/** The server is alive but no simulator runs: only pings, every 5 s. */
function pings(fleet: Fleet, from: number, to: number) {
  for (let now = from; now <= to; now += 5000) fleet.apply({ type: "ping" }, now);
}

describe("event IDs", () => {
  it("keeps the highest ID, also when an event comes twice", () => {
    const fleet = new Fleet();
    expect(fleet.lastEventId).toBeNull();
    fleet.apply(snapshot(10, []), 0);
    fleet.apply(event(12), 0);
    fleet.apply(event(11), 0);
    expect(fleet.lastEventId).toBe(12);
  });

  it("takes a lower ID from a snapshot and drops drivers that are not in it", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(812, [driver("D0001"), driver("D0002")]), 0);
    fleet.apply(snapshot(3, [driver("D0002")]), 100);
    expect(fleet.lastEventId).toBe(3);
    expect(fleet.features(100).features.map((f) => f.properties.id)).toEqual(["D0002"]);
  });
});

describe("driver positions", () => {
  it("moves only the drivers in the message", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001"), driver("D0002")]), 0);
    fleet.apply(locations({ id: "D0001" }), 1000);
    const [moved, still] = fleet.features(5000).features;
    expect(moved.geometry.coordinates).toEqual([80.25, 13.0005]);
    expect(still.geometry.coordinates).toEqual([80.25, 13]);
    expect(fleet.anyMoving(1500)).toBe(true);
    expect(fleet.anyMoving(5000)).toBe(false);
  });

  it("does not draw a driver without a position, but counts it", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001", { loc: null, online: false, sim_ts: null })]), 0);
    expect(fleet.features(0).features).toEqual([]);
    expect(fleet.counts(0)).toMatchObject({ total: 1, offline: 1 });
  });

  it("ignores a driver it was never told about", () => {
    const fleet = new Fleet();
    fleet.apply(locations({ id: "D9999" }), 0);
    expect(fleet.counts(0).total).toBe(0);
  });
});

describe("online and offline", () => {
  it("counts online drivers by status and offline ones apart", () => {
    const fleet = new Fleet();
    fleet.apply(
      snapshot(1, [
        driver("D0001"), driver("D0002", { status: "busy" }), driver("D0003", { status: "offered" }),
        driver("D0004", { status: "busy", online: false }),
      ]),
      0,
    );
    expect(fleet.counts(0)).toEqual({ total: 4, online: 3, offline: 1, free: 1, offered: 1, busy: 1 });
  });

  it("goes offline after 10 s without GPS and comes back with the next point", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    pings(fleet, 5000, 10_000);
    expect(online(fleet, 10_000)).toBe(1);
    expect(online(fleet, 10_001)).toBe(0);
    fleet.apply(locations({ id: "D0001" }), 11_000);
    expect(online(fleet, 11_000)).toBe(1);
  });

  it("stays online while the clock is paused, and paused time does not count afterwards", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    fleet.apply(clock(true), 4000);
    fleet.apply(clock(true), 30_000);
    expect(online(fleet, 60_000)).toBe(1);
    fleet.apply(clock(false), 60_000);
    pings(fleet, 60_000, 70_000);
    expect(online(fleet, 66_000)).toBe(1);
    expect(online(fleet, 66_001)).toBe(0);
  });

  it("does not blame drivers when the connection is what went silent", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    fleet.apply(locations({ id: "D0001" }), 1000);
    expect(online(fleet, 60_000)).toBe(1);
  });
});

describe("latency samples", () => {
  it("measures each new point once and leaves out backlog", () => {
    const onLatency = vi.fn();
    const fleet = new Fleet(onLatency);
    fleet.apply(snapshot(1, [driver("D0001"), driver("D0002")]), 0);
    fleet.apply(locations({ id: "D0001", sent_at: 900 }, { id: "D0002", sent_at: 500, backlog: true }), 1000);
    fleet.apply(locations({ id: "D0001", sent_at: 900 }), 1250);
    expect(onLatency.mock.calls).toEqual([[100, 1000]]);
  });
});

describe("markers", () => {
  const marker = (fleet: Fleet, now: number, snap = false) => fleet.features(now, snap).features[0].properties;

  it("shows a busy driver as a dot until it has moved, then as an arrow the way it goes", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001", { status: "busy" })]), 0);
    expect(marker(fleet, 0)).toMatchObject({ marker: "busy-unknown", heading: 0 });
    fleet.apply(locations({ id: "D0001", lat: 13, lng: 80.2506 }), 1000);
    expect(marker(fleet, 1000).marker).toBe("busy");
    expect(marker(fleet, 1000).heading).toBeCloseTo(90, 0);
  });

  it("knows the direction already when a free driver becomes busy", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    fleet.apply(locations({ id: "D0001", lat: 12.9995 }), 1000);
    expect(marker(fleet, 1000)).toMatchObject({ marker: "free", heading: 0 });
    fleet.apply(orderEvent(2, "order.accepted", "D0001"), 1250);
    expect(marker(fleet, 1250)).toMatchObject({ marker: "busy", heading: 180 });
  });

  it("shows offline before any work status", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001", { status: "busy", online: false })]), 0);
    expect(marker(fleet, 0).marker).toBe("offline");
    expect(fleet.places(0)).toEqual([
      { id: "D0001", name: "D0001", controller: "sim", activity: "offline", position: { lat: 13, lng: 80.25 } },
    ]);
  });

  it("goes straight to the last point with reduced motion", () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    fleet.apply(locations({ id: "D0001" }), 1000);
    expect(fleet.features(1000).features[0].geometry.coordinates).toEqual([80.25, 13]);
    expect(fleet.features(1000, true).features[0].geometry.coordinates).toEqual([80.25, 13.0005]);
  });
});

describe("driver status", () => {
  const busy = (fleet: Fleet) => fleet.places(0)[0].activity;
  const started = () => {
    const fleet = new Fleet();
    fleet.apply(snapshot(1, [driver("D0001")]), 0);
    return fleet;
  };

  it("is not undone by a position message that arrives after the assignment", () => {
    const fleet = started();
    fleet.apply(orderEvent(2, "order.assigned", "D0001"), 0);
    // An old server, or an old message in flight, may still carry a status. It must not be read.
    const late = { ...locations({ id: "D0001" }), drivers: [{ id: "D0001", lat: 13, lng: 80.25, sim_ts: "", sent_at: 2, backlog: false, status: "free" }] };
    fleet.apply(late as DispatchMessage, 1000);
    expect(busy(fleet)).toBe("offered");
  });

  it("follows the event table, and frees the previous driver on reject and timeout", () => {
    const fleet = started();
    const returned = (event_id: number, event_type: string): DispatchMessage => ({
      type: "event", event_id, event_type, sim_ts: null,
      payload: { ...order({ status: "created", driver_id: null }), previous_driver_id: "D0001" },
    });
    const steps: [DispatchMessage, string][] = [
      [orderEvent(2, "order.assigned", "D0001"), "offered"],
      [returned(3, "order.rejected"), "free"],
      [orderEvent(4, "order.assigned", "D0001"), "offered"],
      [returned(5, "order.offer_expired"), "free"],
      [orderEvent(6, "order.assigned", "D0001"), "offered"],
      [orderEvent(7, "order.accepted", "D0001"), "busy"],
      [orderEvent(8, "order.picked_up", "D0001"), "busy"],
      [orderEvent(9, "order.delivered", "D0001"), "free"],
    ];
    for (const [message, status] of steps) {
      fleet.apply(message, 0);
      expect(busy(fleet)).toBe(status);
    }
    fleet.apply(orderEvent(6, "order.assigned", "D0001"), 0); // an old event again changes nothing
    expect(busy(fleet)).toBe("free");
  });

  it("takes the controller from driver.control", () => {
    const fleet = started();
    fleet.apply({ type: "event", event_id: 2, event_type: "driver.control", sim_ts: null, payload: { driver_id: "D0001", controller: "human" } }, 0);
    expect(fleet.places(0)[0].controller).toBe("human");
  });

  it("marks a busy driver with a late order, and rings the selected one", () => {
    const fleet = started();
    fleet.apply(clock(true), 0);
    fleet.apply(orderEvent(2, "order.accepted", "D0001"), 0);
    expect(fleet.features(0).features[0].properties).toMatchObject({ marker: "busy-unknown", selected: false });
    fleet.apply(
      { type: "event", event_id: 3, event_type: "order.eta_updated", sim_ts: null, payload: { order_id: "O00001", new_eta: "2026-12-23T11:00:00+05:30" } },
      0,
    );
    expect(fleet.features(0, false, "D0001").features[0].properties).toMatchObject({ marker: "late-unknown", selected: true });
  });
});
