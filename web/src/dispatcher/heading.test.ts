import { describe, expect, it } from "vitest";
import type { LatLng } from "../contract";
import { headingAt, nextHeading, TURN_MS, type Heading } from "./heading";
import type { Motion } from "./motion";

const START = { lat: 13, lng: 80.25 };
/** A point this many metres from START. */
const at = (north: number, east: number): LatLng => ({
  lat: START.lat + north / 111_320,
  lng: START.lng + east / (111_320 * Math.cos((START.lat * Math.PI) / 180)),
});
const move = (to: LatLng, jumped = false): Motion => ({ from: to, to, startMs: 0, simMs: null, jumped });

/** The heading after each point, one second apart. The first point is where the driver appears. */
function headings(...points: [number, number][]): (number | null)[] {
  let heading: Heading | null = null;
  return points.map(([north, east], index) => {
    heading = nextHeading(heading, move(at(north, east), index === 0), index * 1000);
    return heading.degrees === null ? null : Math.round(heading.degrees) % 360;
  });
}

describe("direction from positions", () => {
  it("is unknown at first and then follows a straight road", () => {
    expect(headings([0, 0], [70, 0], [140, 0], [210, 0])).toEqual([null, 0, 0, 0]);
    expect(headings([0, 0], [0, -70])).toEqual([null, 270]);
  });

  it("believes a 90 degree turn at the second point", () => {
    expect(headings([0, 0], [70, 0], [70, 70], [70, 140])).toEqual([null, 0, 0, 90]);
  });

  it("believes a U-turn at the second point", () => {
    expect(headings([0, 0], [70, 0], [140, 0], [70, 0], [0, 0])).toEqual([null, 0, 0, 0, 180]);
  });

  it("follows a bend of up to 60 degrees at once", () => {
    expect(headings([0, 0], [70, 0], [105, 60])).toEqual([null, 0, 60]);
  });

  it("does not change while standing still with noise under 25 m", () => {
    expect(headings([0, 0], [70, 0], [60, 15], [80, -12], [55, 5], [70, 20])).toEqual([null, 0, 0, 0, 0, 0]);
    expect(headings([0, 0], [10, 10], [-15, 5])).toEqual([null, null, null]);
  });

  it("is not turned by one 80 m spike", () => {
    expect(headings([0, 0], [40, 0], [80, 80], [120, 0], [160, 0])).toEqual([null, 0, 0, 0, 0]);
    expect(headings([0, 0], [70, 0], [70, 80], [70, 0])).toEqual([null, 0, 0, 0]);
  });

  it("starts again after a jump", () => {
    const before = nextHeading(nextHeading(null, move(at(0, 0), true), 0), move(at(70, 0)), 1000);
    const jumped = nextHeading(before, move(at(5000, 5000), true), 2000);
    expect(jumped.degrees).toBeNull();
    expect(nextHeading(jumped, move(at(5000, 5070)), 3000).degrees).toBeCloseTo(90, 0);
  });
});

describe("the drawn arrow", () => {
  const turning = (turnFrom: number, degrees: number): Heading => ({
    anchor: START, degrees, candidate: null, turnFrom, turnStartMs: 1000,
  });

  it("turns steadily, the short way round, in 300 ms", () => {
    expect(headingAt(turning(350, 20), 1000)).toBe(350);
    expect(headingAt(turning(350, 20), 1000 + TURN_MS / 2)).toBeCloseTo(5);
    expect(headingAt(turning(20, 350), 1000 + TURN_MS / 2)).toBeCloseTo(5);
    expect(headingAt(turning(350, 20), 9000)).toBe(20);
  });

  it("shows the first direction at once", () => {
    const first = nextHeading(nextHeading(null, move(at(0, 0), true), 0), move(at(0, 70)), 1000);
    expect(headingAt(first, 1000)).toBeCloseTo(90, 0);
  });
});
