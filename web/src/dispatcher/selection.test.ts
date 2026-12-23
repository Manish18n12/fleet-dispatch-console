import { describe, expect, it } from "vitest";
import { clickAction, type ClickContext } from "./selection";

const idle: ClickContext = { picking: false, selection: null, orderStatus: undefined };
const openOrder = (orderStatus: "created" | "assigned"): ClickContext => ({
  picking: false, selection: { kind: "order", id: "O00001" }, orderStatus,
});
const driverPanel = { type: "open", next: { kind: "driver", id: "D0001" } };

describe("what a click on the map means", () => {
  it("places the point being picked, also on a driver or a zone board", () => {
    const picking: ClickContext = { picking: true, selection: { kind: "create" }, orderStatus: undefined };
    expect(clickAction(picking, "D0001", null)).toEqual({ type: "place" });
    expect(clickAction(picking, null, "Z-OMR")).toEqual({ type: "place" });
  });

  it("chooses a driver while an order without one is open", () => {
    expect(clickAction(openOrder("created"), "D0001", null)).toEqual({ type: "choose", driverId: "D0001" });
  });

  it("opens the driver when nothing else waits for the click", () => {
    expect(clickAction(idle, "D0001", null)).toEqual(driverPanel);
    expect(clickAction(openOrder("assigned"), "D0001", null)).toEqual(driverPanel);
    expect(clickAction({ ...idle, selection: { kind: "zone", id: "Z-OMR" } }, "D0001", null)).toEqual(driverPanel);
  });

  it("opens a zone from its board, and does nothing on bare map", () => {
    expect(clickAction(idle, null, "Z-OMR")).toEqual({ type: "open", next: { kind: "zone", id: "Z-OMR" } });
    expect(clickAction(idle, null, null)).toBeNull();
    expect(clickAction(openOrder("created"), null, null)).toBeNull();
  });

  it("leaves a half filled new order alone", () => {
    const creating: ClickContext = { picking: false, selection: { kind: "create" }, orderStatus: undefined };
    expect(clickAction(creating, "D0001", null)).toBeNull();
    expect(clickAction(creating, null, "Z-OMR")).toBeNull();
  });
});
