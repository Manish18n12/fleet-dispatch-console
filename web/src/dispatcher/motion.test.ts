import { describe, expect, it } from "vitest";
import { distanceMetres, GAP_MS, isMoving, MOVE_MS, moveTo, positionAt } from "./motion";

const A = { lat: 13.0, lng: 80.25 };
const B = { lat: 13.001, lng: 80.25 }; // 111 m north
const FAR = { lat: 13.1, lng: 80.25 }; // 11 km north

describe("marker movement", () => {
  it("draws the first point where it is", () => {
    const first = moveTo(null, A, 0, 1000);
    expect(positionAt(first, 1000)).toEqual(A);
  });

  it("slides steadily from the old point to the new one, then stops there", () => {
    const motion = moveTo(moveTo(null, A, 0, 0), B, 10_000, 1000);
    expect(positionAt(motion, 1000)).toEqual(A);
    expect(positionAt(motion, 1000 + MOVE_MS / 2).lat).toBeCloseTo(13.0005, 6);
    expect(positionAt(motion, 1000 + MOVE_MS)).toEqual(B);
    expect(positionAt(motion, 60_000)).toEqual(B);
    expect(isMoving(motion, 1000 + MOVE_MS - 1)).toBe(true);
    expect(isMoving(motion, 1000 + MOVE_MS)).toBe(false);
  });

  it("starts the next slide from where the marker is drawn, so it never twitches", () => {
    const first = moveTo(moveTo(null, A, 0, 0), B, 10_000, 1000);
    const drawn = positionAt(first, 1500);
    const next = moveTo(first, { lat: 13.002, lng: 80.25 }, 20_000, 1500);
    expect(positionAt(next, 1500)).toEqual(drawn);
  });

  it("jumps after a gap", () => {
    const motion = moveTo(moveTo(null, A, 0, 0), B, 10_000, GAP_MS + 1);
    expect(positionAt(motion, GAP_MS + 1)).toEqual(B);
  });

  it("jumps when the distance is impossible for a vehicle", () => {
    const motion = moveTo(moveTo(null, A, 0, 0), FAR, 10_000, 1000);
    expect(positionAt(motion, 1000)).toEqual(FAR);
  });

  it("allows a longer slide when more simulated time has passed", () => {
    const point = { lat: 13.005, lng: 80.25 }; // 557 m
    const start = moveTo(null, A, 0, 0);
    expect(positionAt(moveTo(start, point, 10_000, 1000), 1000)).toEqual(A);
    expect(positionAt(moveTo(start, point, 1000, 1000), 1000)).toEqual(point);
  });

  it("jumps when simulated time goes back, because the simulator was reset", () => {
    const motion = moveTo(moveTo(null, A, 50_000, 0), B, 0, 1000);
    expect(positionAt(motion, 1000)).toEqual(B);
  });

  it("measures distance in metres", () => {
    expect(distanceMetres(A, B)).toBeCloseTo(111.3, 1);
    expect(distanceMetres(A, { lat: 13.0, lng: 80.26 })).toBeCloseTo(1084.7, 0);
  });
});
