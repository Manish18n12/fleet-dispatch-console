import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DispatchMessage, Driver, Order } from "../contract";
import DispatcherApp from "./DispatcherApp";
import type { MapClick, MapLines } from "./fleetMap";
import { FakeWebSocket } from "./testing/fakeWebSocket";
import { order } from "./testing/orders";

const map = vi.hoisted(() => ({ click: (() => {}) as MapClick, setDriverLines: vi.fn() }));

vi.mock("./fleetMap", () => ({
  FleetMap: class {
    setZones = () => {};
    setFreeByZone = () => {};
    setDrivers = () => {};
    setPins = () => {};
    setDriverLines = map.setDriverLines;
    setIncidents = () => {};
    setPanelOpen = () => {};
    destroy = () => {};
    constructor(_container: HTMLElement, _onBasemap: unknown, onClick: MapClick) {
      map.click = onClick;
    }
  },
}));

const ZONES = {
  type: "FeatureCollection",
  features: [{
    type: "Feature", properties: { id: "Z-SOUTH", name: "South Zone" },
    geometry: { type: "Polygon", coordinates: [[[80.2, 12.9], [80.3, 12.9], [80.3, 13.1], [80.2, 13.1], [80.2, 12.9]]] },
  }],
};
const ROUTE = { type: "LineString", coordinates: [[80.23, 13.02], [80.24, 13.03]] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
let zonesAnswer = () => answer(200, ZONES);
let routeAnswer = () => answer(200, { line: ROUTE });

beforeEach(() => {
  zonesAnswer = () => answer(200, ZONES);
  routeAnswer = () => answer(200, { line: ROUTE });
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.startsWith("/api/zones")) return zonesAnswer();
    return url.includes("/trail") ? answer(200, { line: null }) : routeAnswer();
  });
  FakeWebSocket.all = [];
  map.setDriverLines.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const driver = (id: string, more: Partial<Driver> = {}): Driver => ({
  id, name: `Name ${id}`, status: "free", controller: "sim", online: true, loc: { lat: 13.02, lng: 80.23 },
  sim_ts: "2026-12-23T09:12:34+05:30", zone_id: null, current_order_id: null, ...more,
});
const assigned = order({ status: "assigned", driver_id: "D0001", zone_id: "Z-SOUTH" });

async function openPage(orders: Order[] = [assigned], strict = false) {
  render(<DispatcherApp />, { reactStrictMode: strict });
  await vi.waitFor(() => expect(FakeWebSocket.all).toHaveLength(1));
  await act(async () => void (await import("./MapCanvas")));
  const drivers = [driver("D0001", { status: "busy", controller: "human" }), driver("D0002")];
  act(() =>
    FakeWebSocket.latest.serverSends({
      type: "snapshot", last_event_id: 1, drivers, orders, incidents: [],
    } satisfies DispatchMessage),
  );
}

const region = (name: string) => within(screen.getByRole("region", { name }));
const click = (driverId: string | null, zoneId: string | null = null) =>
  act(() => map.click({ lat: 13.02, lng: 80.23 }, driverId, zoneId, null));
const lines = () => map.setDriverLines.mock.lastCall![0] as MapLines;

it("opens a driver from a click on the map, with its state, order, position and lines", async () => {
  await openPage();
  click("D0001");
  const panel = region("Driver D0001");
  expect(panel.getByText("Name D0001")).toBeTruthy();
  expect(panel.getByText("Busy, driven from a phone")).toBeTruthy();
  expect(panel.getByText("at 09:12:34 simulated")).toBeTruthy();
  expect(await panel.findByText("No movement in the last 30 minutes.")).toBeTruthy();
  await vi.waitFor(() => expect(lines().route).toEqual(ROUTE));

  fireEvent.click(panel.getByRole("button", { name: "Order 1" }));
  expect(screen.getByRole("region", { name: "Order 1" })).toBeTruthy();
  await vi.waitFor(() => expect(lines().route).toBeUndefined());
});

it("opens the assigned driver from the order panel, and closing removes the lines", async () => {
  await openPage();
  fireEvent.click(screen.getByRole("button", { name: /Order 1(?!\d)/ }));
  fireEvent.click(region("Order 1").getByRole("button", { name: "D0001" }));
  await vi.waitFor(() => expect(lines().route).toEqual(ROUTE));
  fireEvent.click(region("Driver D0001").getByRole("button", { name: "Close" }));
  await vi.waitFor(() => expect(lines().route).toBeUndefined());
  expect(screen.queryByRole("region", { name: "Driver D0001" })).toBeNull();
});

it("says when there is no route, and offers to try again after an error", async () => {
  routeAnswer = () => answer(200, { line: null });
  await openPage([]);
  click("D0002");
  expect(await screen.findByText("No route now.")).toBeTruthy();
  routeAnswer = () => answer(404, { error: { code: "driver_not_found", message: "No driver D0001." } });
  click("D0001");
  expect((await screen.findByRole("alert")).textContent).toContain("No driver D0001.");
  routeAnswer = () => answer(200, { line: ROUTE });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("opens a zone from its table row and its board, and follows the live data", async () => {
  await openPage();
  fireEvent.click(await screen.findByRole("button", { name: "South Zone" }));
  const panel = region("South Zone");
  const cells = (table: string, name: string) =>
    within(within(panel.getByRole("table", { name: table })).getByRole("row", { name: new RegExp(`^${name}`) }))
      .getAllByRole("cell").map((cell) => cell.textContent);
  expect(cells("Drivers by state", "Free")).toEqual(["1"]);
  expect(cells("Orders by status", "Assigned")).toEqual(["1", "0"]);
  act(() =>
    FakeWebSocket.latest.serverSends({
      type: "event", event_id: 2, event_type: "order.delivered", sim_ts: null,
      payload: { ...assigned, status: "delivered" },
    }),
  );
  expect(cells("Orders by status", "Delivered")).toEqual(["1", ""]);
  expect(panel.getByText("No open orders in South Zone.")).toBeTruthy();

  fireEvent.click(panel.getByRole("button", { name: /D0002/ }));
  expect(screen.getByRole("region", { name: "Driver D0002" })).toBeTruthy();
  click(null, "Z-SOUTH");
  expect(screen.getByRole("region", { name: "South Zone" })).toBeTruthy();
});

it("gives focus back to what opened the panel, also in StrictMode", async () => {
  await openPage([assigned], true);
  const zone = await screen.findByRole("button", { name: "South Zone" });
  zone.focus();
  fireEvent.click(zone);
  fireEvent.click(region("South Zone").getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "South Zone" }));
});

it("opens an order from the zone panel", async () => {
  await openPage();
  await screen.findByRole("button", { name: "South Zone" });
  click(null, "Z-SOUTH");
  fireEvent.click(within(region("South Zone").getByRole("list", { name: "Open orders" })).getByRole("button"));
  expect(screen.getByRole("region", { name: "Order 1" })).toBeTruthy();
});
