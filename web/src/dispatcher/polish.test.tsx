import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CopilotAnswer, DispatchMessage, Driver, Incident, Order } from "../contract";
import DispatcherApp from "./DispatcherApp";
import type { MapClick } from "./fleetMap";
import { FakeWebSocket } from "./testing/fakeWebSocket";
import { order } from "./testing/orders";

const map = vi.hoisted(() => ({ click: (() => {}) as MapClick, setPanelOpen: vi.fn() }));

vi.mock("./fleetMap", () => ({
  FleetMap: class {
    setZones = () => {};
    setFreeByZone = () => {};
    setDrivers = () => {};
    setPins = () => {};
    setIncidents = () => {};
    setDriverLines = () => {};
    setPanelOpen = map.setPanelOpen;
    destroy = () => {};
    constructor(_container: HTMLElement, _onBasemap: unknown, onClick: MapClick) {
      map.click = onClick;
    }
  },
}));

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, code: string, message: string) => answer(status, { error: { code, message } });
const posts = vi.fn<(url: string, body: unknown) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    options?.method === "POST"
      ? posts(url, options.body && JSON.parse(String(options.body)))
      : Promise.resolve(answer(200, { type: "FeatureCollection", features: [] })),
  );
  FakeWebSocket.all = [];
  // Suggestions never answer unless a test says so.
  posts.mockReset().mockImplementation(() => new Promise(() => {}));
  map.setPanelOpen.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const driver = (id: string, more: Partial<Driver> = {}): Driver => ({
  id, name: `Name ${id}`, status: "free", controller: "sim", online: true, loc: { lat: 13.02, lng: 80.23 },
  sim_ts: null, zone_id: null, current_order_id: null, ...more,
});
const serverSends = (...messages: DispatchMessage[]) =>
  act(() => messages.forEach((message) => FakeWebSocket.latest.serverSends(message)));

async function openPage(orders: Order[] = [order({ id: "O00002" })], incidents: Incident[] = []) {
  render(<DispatcherApp />);
  await vi.waitFor(() => expect(FakeWebSocket.all).toHaveLength(1));
  await act(async () => void (await import("./MapCanvas")));
  serverSends(
    { type: "hello", sim_now: "2026-12-23T09:00:00+05:30", speed: 10, paused: true },
    { type: "snapshot", last_event_id: 1, drivers: [driver("D0001"), driver("D0002")], orders, incidents },
  );
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const openOrder = () => press(/Order 2/);
const panel = (name = "Order 2") => within(screen.getByRole("region", { name }));
const listButton = () => screen.getByRole("button", { name: "Choose another driver" });
const expanded = () => listButton().getAttribute("aria-expanded");
const clickDriver = (id: string) => act(() => map.click({ lat: 13.02, lng: 80.23 }, id, null, null));

it("shows order names in rows, titles and refusals, and sends the real ID", async () => {
  posts.mockImplementation(async (url) =>
    url.endsWith("/suggestions")
      ? refusal(409, "order_not_open", "Order O00002 is not open.")
      : refusal(409, "driver_not_free", "Driver D0001 already has order O00007."),
  );
  await openPage();
  openOrder();
  expect(screen.getByRole("heading", { name: "Order 2" })).toBeTruthy();
  expect((await screen.findByText(/No suggestions/)).textContent).toContain("Order 2 is not open.");
  press("Choose another driver");
  fireEvent.click(panel().getByRole("button", { name: /D0001/ }));
  press("Assign to D0001");
  expect(await screen.findByText(/already has order 7\./)).toBeTruthy();
  expect(posts.mock.lastCall).toEqual(["/api/orders/O00002/assign", { driver_id: "D0001", source: "manual" }]);
  expect(document.body.textContent).not.toMatch(/O\d{5}/);
});

it("shows names in incidents, server problems and copilot answers, but leaves the driver's note as written", async () => {
  const reply: CopilotAnswer = {
    answer: "D0001 is late with O00002. There is no order O00009.",
    ids: { drivers: ["D0001"], orders: ["O00002", "O00009"], zones: [] },
    tool_calls: [{ name: "order_details", args: { order_id: "O00002" } }],
    source: "llm",
    sim_now: "2026-12-23T09:13:36+05:30",
  };
  posts.mockImplementation(async () => answer(200, reply));
  await openPage([order({ id: "O00002" })], [{
    id: "I00001", driver_id: "D0001", type: "traffic", location_text: null, loc: { lat: 13.02, lng: 80.23 },
    expected_delay_min: 15, raw_text: "O00002 is stuck", source: "llm", sim_ts: "2026-12-23T09:05:00+05:30",
    affected_order_ids: ["O00002", "O00003"],
  }]);
  serverSends({ type: "error", code: "bad", message: "Cannot read O00002." });
  expect(await screen.findByText("The server reported a problem: Cannot read Order 2.")).toBeTruthy();

  press("Incidents 1");
  press(/^I00001/);
  const affected = within(panel("Incident I00001").getByRole("list", { name: "Affected orders" }));
  expect(affected.getByRole("button", { name: "Order 2" })).toBeTruthy();
  expect(affected.getByText("Order 3")).toBeTruthy();
  expect(screen.getByText("“O00002 is stuck”")).toBeTruthy();

  press("Copilot");
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Who is late?" } });
  press("Ask");
  const log = () => within(screen.getByRole("log", { name: "Answers" }));
  const link = await log().findByRole("button", { name: "Order 2" });
  // Listed by the reply but unknown to the page: plain text, checked by the real ID.
  expect(log().queryByRole("button", { name: /9/ })).toBeNull();
  expect(log().getByText(/There is no order 9\./)).toBeTruthy();
  expect(log().getByText(/Looked up: details of Order 2\./)).toBeTruthy();
  fireEvent.click(link);
  expect(screen.getByRole("region", { name: "Order 2" })).toBeTruthy();
});

it("keeps the full driver list closed until asked, after the suggestions and before the facts", async () => {
  await openPage();
  openOrder();
  expect(expanded()).toBe("false");
  expect(panel().queryByRole("list", { name: "Free drivers" })).toBeNull();
  const body = screen.getByRole("region", { name: "Order 2" }).textContent!;
  const places = ["Needs a driver", "Top 3 suggestions", "Choose another driver", "Pickup", "Cancel order"]
    .map((words) => body.indexOf(words));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  fireEvent.click(listButton());
  expect(expanded()).toBe("true");
  expect(panel().getByRole("list", { name: "Free drivers" })).toBeTruthy();
});

it("opens the list for a driver clicked on the map, and forgets the choice when closed", async () => {
  await openPage();
  openOrder();
  clickDriver("D0002");
  expect(expanded()).toBe("true");
  expect(screen.getByRole("button", { name: "Assign to D0002" })).toBeTruthy();
  fireEvent.click(listButton());
  expect(expanded()).toBe("false");
  clickDriver("D0002"); // the same driver again opens it again
  expect(screen.getByRole("button", { name: "Assign to D0002" })).toBeTruthy();
});

it.each([
  ["fail", refusal(503, "db_down", "Database is down."), /No suggestions/],
  ["are empty", answer(200, { order_id: "O00002", source: "rule", suggestions: [] }), "No free driver is online."],
])("still offers the list when suggestions %s", async (_, response, words) => {
  posts.mockResolvedValue(response);
  await openPage();
  openOrder();
  await screen.findByText(words, { selector: ".suggestions p" });
  expect(listButton()).toBeTruthy();
});

it("tells the map when a panel opens and closes, not when one replaces another", async () => {
  await openPage();
  await vi.waitFor(() => expect(map.setPanelOpen).toHaveBeenLastCalledWith(false));
  map.setPanelOpen.mockClear();
  openOrder();
  const slot = document.querySelector(".panel-slot");
  press("Copilot");
  expect(document.querySelector(".panel-slot")).toBe(slot);
  press("Close");
  expect(map.setPanelOpen.mock.calls).toEqual([[true], [false]]);
});

it("opens the latency details, and Escape or a click outside closes them without closing the panel", async () => {
  await openPage();
  openOrder();
  const button = screen.getByRole("button", { name: /^Update latency/ });
  const details = () => screen.queryByRole("heading", { name: "Update latency" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(details()).toBeNull();

  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(details()).toBeTruthy();
  fireEvent.keyDown(button, { key: "Escape" });
  expect(details()).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("region", { name: "Order 2" })).toBeTruthy();

  fireEvent.click(button);
  fireEvent.click(details()!);
  expect(details()).toBeTruthy();
  (document.activeElement as HTMLElement).blur();
  fireEvent.click(document.body);
  expect(details()).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("marks a slow p95 in the header line", async () => {
  await openPage();
  serverSends({
    type: "locations",
    server_sent_at: Date.now(),
    drivers: [{ id: "D0001", lat: 13, lng: 80.25, sim_ts: "", sent_at: Date.now() - 3000, backlog: false }],
  });
  await vi.waitFor(() => expect(document.querySelector(".latency-value")!.classList).toContain("over-target"));
});
