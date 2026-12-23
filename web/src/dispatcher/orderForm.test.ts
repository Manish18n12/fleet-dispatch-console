import { describe, expect, it } from "vitest";
import { checkDraft, parsePoint, timeAfter } from "./orderForm";

const NOW = Date.parse("2026-12-23T09:00:20+05:30");
const GOOD = { pickup: "13.0418, 80.2341", dropoff: " 13.05,80.25 ", time: "09:45" };

describe("order form", () => {
  it("reads a typed point and refuses other text", () => {
    expect(parsePoint("13.0418, 80.2341")).toEqual({ lat: 13.0418, lng: 80.2341 });
    for (const text of ["", "13.04", "a, b", "95, 80", "13, 200"]) expect(parsePoint(text)).toBeNull();
  });

  it("makes the request with a Chennai time", () => {
    expect(checkDraft(GOOD, NOW).body).toEqual({
      pickup: { lat: 13.0418, lng: 80.2341 },
      dropoff: { lat: 13.05, lng: 80.25 },
      deadline: "2026-12-23T09:45:00+05:30",
    });
  });

  it("names every field that is wrong", () => {
    expect(Object.keys(checkDraft({ pickup: "", dropoff: "x", time: "" }, NOW).errors!)).toEqual([
      "pickup", "dropoff", "time",
    ]);
    expect(checkDraft({ ...GOOD, time: "08:30" }, NOW).errors).toEqual({
      time: "That time has passed. Choose a later one.",
    });
  });

  it("takes a time just after midnight as tomorrow", () => {
    const late = Date.parse("2026-12-23T23:50:00+05:30");
    expect(checkDraft({ ...GOOD, time: "00:20" }, late).body!.deadline).toBe("2026-12-24T00:20:00+05:30");
  });

  it("rounds a quick time up to a whole minute", () => {
    expect(timeAfter(NOW, 45)).toBe("09:46");
  });
});
