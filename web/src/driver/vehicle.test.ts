import { describe, expect, it, vi } from "vitest";
import type { LatLng } from "../contract";
import { distanceM } from "./movement";
import { Vehicle } from "./vehicle";
import { applyItem, IDLE, workFromOffer } from "./work";

const start = { lat: 13.05, lng: 80.25 };
const pickup = { lat: 13.06, lng: 80.25 };
const dropoff = { lat: 13.06, lng: 80.26 };
const offered = workFromOffer({ order_id: "O00001", pickup, dropoff, deadline: "", expires_at: "" });
const toPickup = applyItem(offered, { kind: "accept", order_id: "O00001" });
const toDropoff = applyItem(toPickup, { kind: "picked_up", order_id: "O00001" });

/** The fake road is 1.5 times the straight line, so road metres and map metres can be told apart. */
const straightRoute = async (from: LatLng, to: LatLng) => ({
  line: { type: "LineString" as const, coordinates: [[from.lng, from.lat], [to.lng, to.lat]] as [number, number][] },
  distance_m: distanceM(from, to) * 1.5,
  duration_s: 240,
});
const settle = () => new Promise((resolve) => setTimeout(resolve));

function parked(fetchRoute = vi.fn(straightRoute)) {
  const vehicle = new Vehicle(fetchRoute, () => {});
  vehicle.placeAt(start, null);
  return { vehicle, fetchRoute };
}

describe("Vehicle", () => {
  it("stays parked with no order and while an offer is open", async () => {
    const { vehicle } = parked();
    vehicle.setWork(IDLE);
    vehicle.advance(60);
    vehicle.setWork(offered);
    await settle();
    vehicle.advance(60);
    expect(vehicle.position).toEqual(start);
  });

  it("moves by elapsed time, so one late tick equals many small ones", async () => {
    const [a, b] = [parked().vehicle, parked().vehicle];
    for (const vehicle of [a, b]) vehicle.setWork(toPickup);
    await settle();
    for (let i = 0; i < 60; i++) a.advance(1);
    b.advance(60);
    expect(distanceM(a.position!, b.position!)).toBeLessThan(0.01);
    expect(distanceM(start, b.position!)).toBeCloseTo(distanceM(start, pickup) / 4, 1); // 60 of the 240 seconds
  });

  it("reports the road length of both legs as the distance driven", async () => {
    const { vehicle } = parked();
    vehicle.setWork(toPickup);
    await settle();
    vehicle.advance(10_000);
    expect(vehicle.leg?.state).toBe("arrived");
    vehicle.setWork(toDropoff);
    vehicle.advance(10_000);
    expect(vehicle.position).toEqual(dropoff);
    expect(vehicle.trip?.distance_m).toBeCloseTo((distanceM(start, pickup) + distanceM(pickup, dropoff)) * 1.5, 3);
  });

  it("drives to the drop-off with no network, because that route was loaded with the offer", async () => {
    const { vehicle, fetchRoute } = parked();
    vehicle.setWork(offered);
    await settle();
    fetchRoute.mockRejectedValue(new Error("offline"));
    vehicle.setWork(toPickup);
    vehicle.advance(10_000);
    vehicle.setWork(toDropoff);
    vehicle.advance(10_000);
    expect(vehicle.position).toEqual(dropoff);
  });

  it("says so when no route can be loaded, then tries again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { vehicle, fetchRoute } = parked(vi.fn(straightRoute).mockRejectedValue(new Error("offline")));
    vehicle.setWork(toPickup);
    await settle();
    expect(vehicle.leg?.state).toBe("failed");
    fetchRoute.mockImplementation(straightRoute);
    vi.setSystemTime(Date.now() + 6000);
    vehicle.advance(1);
    await settle();
    vi.useRealTimers();
    expect(vehicle.leg?.state).toBe("driving");
  });
});
