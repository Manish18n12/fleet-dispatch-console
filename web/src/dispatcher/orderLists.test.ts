import { describe, expect, it } from "vitest";
import type { DriverSummary } from "./fleet";
import { freeDrivers, groupOrders, headerSentence, isLate } from "./orderLists";
import { order } from "./testing/orders";

const at = (time: string) => `2026-12-23T${time}:00+05:30`;
const NOW = Date.parse(at("09:00"));
const open = (id: string, deadline: string, more = {}) => order({ id, deadline: at(deadline), ...more });
const driven = (id: string, deadline: string, eta: string | null) =>
  open(id, deadline, { status: "assigned", driver_id: "D0001", eta: eta && at(eta) });

describe("late rule (CONTRACTS.md §2.1)", () => {
  it("uses the later of ETA and the clock, only for open orders", () => {
    expect(isLate(driven("O00001", "09:30", "09:31"), NOW)).toBe(true);
    expect(isLate(driven("O00001", "09:30", "09:30"), NOW)).toBe(false);
    expect(isLate(driven("O00001", "08:59", "08:50"), NOW)).toBe(true);
    expect(isLate(open("O00001", "08:59"), NOW)).toBe(true);
    expect(isLate(open("O00001", "09:00"), NOW)).toBe(false);
    expect(isLate(open("O00001", "08:00", { status: "delivered" }), NOW)).toBe(false);
  });

  it("takes the server's word while there is no clock", () => {
    expect(isLate(open("O00001", "09:30", { at_risk: true }), null)).toBe(true);
  });
});

describe("order groups", () => {
  const groups = groupOrders(
    [
      open("O00001", "09:45"),
      open("O00002", "08:52"),
      driven("O00003", "09:30", "09:35"),
      driven("O00004", "09:30", "09:42"),
      driven("O00005", "09:50", "09:20"),
      driven("O00006", "09:30", "09:16"),
      driven("O00007", "09:40", null),
      open("O00008", "09:10", { status: "cancelled" }),
      open("O00009", "09:10", { status: "delivered" }),
    ],
    NOW,
  );
  const listed = (rows: typeof groups.late) => rows.map(({ order: { id }, fact }) => `${id} ${fact}`);

  it("needs a driver: nearest deadline first, and past deadline stays here", () => {
    expect(listed(groups.needsDriver)).toEqual(["O00002 8 past due", "O00001 due in 45"]);
  });

  it("will be late: worst first", () => {
    expect(listed(groups.late)).toEqual(["O00004 12 late", "O00003 5 late"]);
  });

  it("on time: least spare first, and closed orders are not listed", () => {
    expect(listed(groups.onTime)).toEqual(["O00006 14 spare", "O00005 30 spare", "O00007 No ETA yet"]);
  });

  it("sums up in the header sentence", () => {
    expect(headerSentence(groups)).toBe("2 orders need a driver. 2 will be late.");
    expect(headerSentence({ needsDriver: groups.needsDriver.slice(0, 1), late: [], onTime: [] })).toBe(
      "1 order needs a driver.",
    );
    expect(headerSentence({ needsDriver: [], late: [], onTime: groups.onTime })).toBe(
      "Every open order has a driver and none is late.",
    );
  });
});

it("lists only online free drivers, nearest to the pickup first", () => {
  const driver = (id: string, more: Partial<DriverSummary>): DriverSummary => ({
    id, name: id, controller: "sim", activity: "free", position: { lat: 13, lng: 80.25 }, ...more,
  });
  const found = freeDrivers(
    [
      driver("D0001", { position: { lat: 13.1, lng: 80.25 } }),
      driver("D0002", { position: null }),
      driver("D0003", {}),
      driver("D0004", { activity: "busy" }),
      driver("D0005", { activity: "offline" }),
    ],
    { lat: 13.001, lng: 80.25 },
  );
  expect(found.map(({ id }) => id)).toEqual(["D0003", "D0001", "D0002"]);
  expect(found[0].distanceM).toBeCloseTo(111, 0);
});
