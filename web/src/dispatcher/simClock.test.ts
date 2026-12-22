import { describe, expect, it } from "vitest";
import { formatSimDate, formatSimTime, isStopped, readClock, simNowMs } from "./simClock";

const NINE = "2026-12-23T09:00:00+05:30";
const read = (paused: boolean, sim_now = NINE) => readClock({ sim_now, speed: 10, paused }, 1000);

describe("simulated clock", () => {
  it("moves at the simulator's speed between messages", () => {
    expect(simNowMs(read(false)!, 3000)).toBe(Date.parse(NINE) + 20_000);
  });

  it("stands still while paused", () => {
    expect(simNowMs(read(true)!, 60_000)).toBe(Date.parse(NINE));
    expect(isStopped(read(true)!, 60_000)).toBe(false);
  });

  it("stops 5 real seconds after the last message", () => {
    const clock = read(false)!;
    expect(isStopped(clock, 6000)).toBe(false);
    expect(isStopped(clock, 6001)).toBe(true);
    expect(simNowMs(clock, 60_000)).toBe(Date.parse(NINE) + 50_000);
  });

  it("shows Chennai time, also when the server sends UTC", () => {
    expect(formatSimTime(Date.parse("2026-12-23T03:30:05Z"))).toBe("09:00:05");
    expect(formatSimDate(Date.parse("2026-12-22T20:00:00Z"))).toMatch(/Wed.*23 Dec/);
  });

  it("refuses a time it cannot read", () => {
    expect(read(false, "soon")).toBeNull();
  });
});
