import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DispatchMessage, Driver } from "../contract";
import DispatcherApp from "./DispatcherApp";
import type { BasemapStatus } from "./fleetMap";
import { FakeWebSocket } from "./testing/fakeWebSocket";

const map = vi.hoisted(() => ({
  setZones: vi.fn(),
  setFreeByZone: vi.fn(),
  setDrivers: vi.fn(),
  setPins: vi.fn(),
  setDriverLines: vi.fn(),
  click: (_at: { lat: number; lng: number }, _driverId: string | null) => {},
  loadBasemap: vi.fn(),
  destroy: vi.fn(),
  reportBasemap: (_status: BasemapStatus) => {},
  broken: false,
}));

vi.mock("./fleetMap", () => ({
  FleetMap: class {
    setZones = map.setZones;
    setFreeByZone = map.setFreeByZone;
    setDrivers = map.setDrivers;
    setPins = map.setPins;
    setDriverLines = map.setDriverLines;
    loadBasemap = map.loadBasemap;
    setIncidents = () => {};
    setPanelOpen = () => {};
    destroy = map.destroy;
    constructor(_container: HTMLElement, onBasemap: (status: BasemapStatus) => void, onClick: typeof map.click) {
      if (map.broken) throw new Error("no WebGL");
      map.reportBasemap = onBasemap;
      map.click = onClick;
    }
  },
}));

const ZONES = {
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [] }, properties: { id: "Z-OMR", name: "OMR Zone" } }],
};
const DRIVER: Driver = {
  id: "D0001", name: "Arun K", status: "busy", controller: "sim", online: true, loc: { lat: 13, lng: 80.25 },
  sim_ts: null, zone_id: null, current_order_id: null,
};
const snapshot = (drivers: Driver[]): DispatchMessage => ({
  type: "snapshot", last_event_id: 1, drivers, orders: [], incidents: [],
});
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetchZones = vi.fn<() => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", fetchZones);
  FakeWebSocket.all = [];
  map.broken = false;
  fetchZones.mockReset().mockImplementation(async () => answer(200, ZONES));
  [map.setZones, map.setFreeByZone, map.setDrivers, map.loadBasemap, map.destroy].forEach((mock) => mock.mockReset());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPage() {
  const page = render(<StrictMode><DispatcherApp /></StrictMode>);
  await vi.waitFor(() => expect(FakeWebSocket.all).toHaveLength(1));
  return page;
}
const serverSends = (...messages: DispatchMessage[]) =>
  act(() => messages.forEach((message) => FakeWebSocket.latest.serverSends(message)));
const connection = () => screen.getByRole("status", { name: "Connection" }).textContent;

it("shows waiting states first, then live drivers, zones, clock and latency", async () => {
  await openPage();
  expect(connection()).toBe("Connecting");
  expect(screen.getByText("Waiting for driver positions…")).toBeTruthy();
  const meter = () => within(screen.getByRole("region", { name: "Update latency" }));
  fireEvent.click(meter().getByRole("button", { name: "Update latency p95 –" }));
  expect(screen.getByText(/nothing to measure/)).toBeTruthy();
  fireEvent.click(meter().getByRole("button"));
  expect(screen.queryByText(/nothing to measure/)).toBeNull();
  expect(await screen.findByText("OMR Zone")).toBeTruthy();
  await vi.waitFor(() => expect(map.setZones).toHaveBeenCalledWith(ZONES));

  serverSends(
    { type: "hello", sim_now: "2026-12-23T09:00:00+05:30", speed: 10, paused: true },
    snapshot([DRIVER, { ...DRIVER, id: "D0002", online: false }]),
    {
      type: "locations",
      server_sent_at: Date.now(),
      drivers: [{ id: "D0001", lat: 13, lng: 80.25, sim_ts: "", sent_at: Date.now(), backlog: false }],
    },
  );
  expect(connection()).toBe("Live");
  expect(screen.getByText("of 2 drivers online").parentElement!.textContent).toBe("1 of 2 drivers online");
  expect(screen.getByText("09:00:00")).toBeTruthy();
  expect(screen.getByText("Paused")).toBeTruthy();
  expect(await meter().findByRole("button", { name: /^Update latency p95 \d+ ms$/ })).toBeTruthy();
  expect(window.__fleetLatency!.read().count).toBe(1);
  await vi.waitFor(() => expect(map.setDrivers.mock.lastCall![0].features).toHaveLength(2));
});

const row = (name: string) =>
  within(screen.getByRole("row", { name: new RegExp(`^${name}`) })).getAllByRole("cell").map((cell) => cell.textContent);

it("shows dashes until the drivers are known, then counts that add up", async () => {
  fetchZones.mockImplementation(async () => answer(200, {
    type: "FeatureCollection",
    features: [{
      type: "Feature", properties: { id: "Z-SOUTH", name: "South Zone" },
      geometry: { type: "Polygon", coordinates: [[[80.2, 12.9], [80.3, 12.9], [80.3, 13.1], [80.2, 13.1], [80.2, 12.9]]] },
    }],
  }));
  await openPage();
  await screen.findByText("South Zone");
  expect(row("South Zone")).toEqual(["–", "–", "–", "–"]);
  expect(row("All drivers")).toEqual(["–", "–", "–", "–"]);
  expect(screen.queryByText("No zone")).toBeNull();
  await vi.waitFor(() => expect(map.setFreeByZone).toHaveBeenLastCalledWith(null));

  serverSends(snapshot([DRIVER, { ...DRIVER, id: "D0002", status: "free" }, { ...DRIVER, id: "D0003", loc: null, online: false }]));
  expect(row("South Zone")).toEqual(["1", "0", "1", "0"]);
  expect(row("No zone")).toEqual(["0", "0", "0", "1"]);
  expect(row("All drivers")).toEqual(["1", "0", "1", "1"]);
  expect(map.setFreeByZone).toHaveBeenLastCalledWith(new Map([["Z-SOUTH", 1]]));
});

it("says so when there are no drivers", async () => {
  await openPage();
  serverSends(snapshot([]));
  expect(screen.getByText(/No drivers yet/)).toBeTruthy();
});

it("keeps drawing the last known drivers while it reconnects", async () => {
  await openPage();
  serverSends(snapshot([DRIVER]));
  act(() => FakeWebSocket.latest.serverCloses());
  expect(connection()).toBe("Reconnecting");
  expect(screen.getByText(/Drivers are shown where they were last seen/)).toBeTruthy();
  map.setDrivers.mockClear();
  await vi.waitFor(() => expect(map.setDrivers.mock.lastCall?.[0].features).toHaveLength(1));
});

it("offers a retry when zones fail, and the retry works", async () => {
  fetchZones.mockImplementation(async () => answer(503, { error: { code: "db_down", message: "Database is down." } }));
  await openPage();
  expect((await screen.findByRole("alert")).textContent).toContain("Database is down.");
  fetchZones.mockImplementation(async () => answer(200, ZONES));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("OMR Zone")).toBeTruthy();
});

it("loads failed zones again by itself when the connection comes up", async () => {
  fetchZones.mockImplementation(async () => answer(502, null));
  await openPage();
  await screen.findByRole("alert");
  fetchZones.mockImplementation(async () => answer(200, ZONES));
  serverSends(snapshot([]));
  expect(await screen.findByText("OMR Zone")).toBeTruthy();
});

it("says so when there are no zones", async () => {
  fetchZones.mockImplementation(async () => answer(200, { type: "FeatureCollection", features: [] }));
  await openPage();
  expect(await screen.findByText("No zones are set up in the database.")).toBeTruthy();
});

it("keeps the page working when street map tiles fail", async () => {
  await openPage();
  await vi.waitFor(() => expect(map.setDrivers).toHaveBeenCalled());
  act(() => map.reportBasemap("failed"));
  fireEvent.click(screen.getByRole("button", { name: "Load street map" }));
  expect(map.loadBasemap).toHaveBeenCalledOnce();
});

it("explains when the browser cannot draw the map", async () => {
  map.broken = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openPage();
  expect(await screen.findByText("The map cannot be drawn")).toBeTruthy();
});

it("closes the socket and the map when the page is left", async () => {
  const page = await openPage();
  await vi.waitFor(() => expect(map.setDrivers).toHaveBeenCalled());
  page.unmount();
  expect(FakeWebSocket.latest.closedByPage).toBe(true);
  expect(map.destroy).toHaveBeenCalled();
  expect(window.__fleetLatency).toBeUndefined();
});
