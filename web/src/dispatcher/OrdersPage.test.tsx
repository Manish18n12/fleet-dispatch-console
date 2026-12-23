import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DispatchMessage, Driver, Order } from "../contract";
import DispatcherApp from "./DispatcherApp";
import { FakeWebSocket } from "./testing/fakeWebSocket";
import { order } from "./testing/orders";

type Click = (at: { lat: number; lng: number }, driverId: string | null) => void;
const map = vi.hoisted(() => ({ click: (() => {}) as Click, setPins: vi.fn() }));

vi.mock("./fleetMap", () => ({
  FleetMap: class {
    setZones = () => {};
    setFreeByZone = () => {};
    setDrivers = () => {};
    setPins = map.setPins;
    setDriverLines = () => {};
    setIncidents = () => {};
    setPanelOpen = () => {};
    destroy = () => {};
    constructor(_container: HTMLElement, _onBasemap: unknown, onClick: Click) {
      map.click = onClick;
    }
  },
}));

const driver = (id: string, more: Partial<Driver> = {}): Driver => ({
  id, name: `Name ${id}`, status: "free", controller: "sim", online: true, loc: { lat: 13.02, lng: 80.23 },
  sim_ts: null, zone_id: null, current_order_id: null, ...more,
});
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, code: string, message: string) => answer(status, { error: { code, message } });
const posts = vi.fn<(url: string, body: unknown) => Promise<Response>>();
// The order panel also asks for suggestions; these tests are about the manual list, so that call never ends.
const suggestions = () => new Promise<Response>(() => {});

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url.endsWith("/suggestions")
      ? suggestions()
      : options?.method === "POST"
      ? posts(url, options.body && JSON.parse(String(options.body)))
      : Promise.resolve(answer(200, { type: "FeatureCollection", features: [] })),
  );
  FakeWebSocket.all = [];
  posts.mockReset();
  map.setPins.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const serverSends = (...messages: DispatchMessage[]) =>
  act(() => messages.forEach((message) => FakeWebSocket.latest.serverSends(message)));

async function openPage(orders: Order[] = [order()]) {
  render(<DispatcherApp />);
  await vi.waitFor(() => expect(FakeWebSocket.all).toHaveLength(1));
  await screen.findByRole("region", { name: "Orders" });
  await act(async () => void (await import("./MapCanvas")));
  serverSends(
    { type: "hello", sim_now: "2026-12-23T09:00:00+05:30", speed: 10, paused: true },
    { type: "snapshot", last_event_id: 1, drivers: [driver("D0001"), driver("D0002")], orders, incidents: [] },
  );
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const openOrder = () => press(/Order 1(?!\d)/);
/** The full driver list is closed until it is asked for. */
const openDriverList = () => press("Choose another driver");
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const panel = (name: string) => within(screen.getByRole("region", { name }));
const event = (event_id: number, event_type: string, payload: unknown): DispatchMessage => ({
  type: "event", event_id, event_type, sim_ts: null, payload,
});

it("shows loading, then empty, and keeps the list while reconnecting", async () => {
  render(<DispatcherApp />);
  expect(screen.getByText("Waiting for orders…")).toBeTruthy();
  cleanup();
  FakeWebSocket.all = [];
  await openPage([]);
  expect(screen.getByText("No open orders. Create one, or start a scenario.")).toBeTruthy();
  act(() => FakeWebSocket.latest.serverCloses());
  expect(screen.getByText("Connection lost. This list may be out of date.")).toBeTruthy();
});

it("lists orders in groups with counts and a header sentence", async () => {
  await openPage([order(), order({ id: "O00002", status: "assigned", driver_id: "D0001", eta: "2026-12-23T09:57:00+05:30" })]);
  expect(screen.getByText("1 order needs a driver. 1 will be late.")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "Needs a driver" })).getByRole("button").textContent).toContain("due in 45");
  expect(within(screen.getByRole("list", { name: "Will be late" })).getByRole("button").textContent).toContain("12 late");
});

it("says what is missing beside each field and sends nothing", async () => {
  await openPage([]);
  press("Create order");
  fireEvent.click(panel("Create order").getByRole("button", { name: "Create order" }));
  expect(screen.getAllByText(/Pick a point on the map/)).toHaveLength(2);
  expect(screen.getByText("Set the time to deliver by.")).toBeTruthy();
  expect(posts).not.toHaveBeenCalled();
});

it("fills points from the map, keeps the values when refused, then opens the new order", async () => {
  await openPage([]);
  press("Create order");
  press("Pick pickup on the map");
  act(() => map.click({ lat: 13.02, lng: 80.23 }, null));
  expect((screen.getByLabelText("Pickup") as HTMLInputElement).value).toBe("13.02000, 80.23000");
  type("Drop-off", "13.05, 80.25");
  press("+45 min");
  expect(map.setPins.mock.lastCall![0].map((pin: { label: string }) => pin.label)).toEqual(["Pickup", "Drop-off"]);

  posts.mockResolvedValueOnce(refusal(422, "not_near_a_road", "The drop-off is not near a road."));
  const submit = () => fireEvent.click(panel("Create order").getByRole("button", { name: "Create order" }));
  submit();
  expect(await screen.findByText("The drop-off is not near a road.")).toBeTruthy();
  expect((screen.getByLabelText("Drop-off") as HTMLInputElement).value).toBe("13.05, 80.25");

  posts.mockResolvedValueOnce(answer(201, order()));
  submit();
  expect(await screen.findByRole("region", { name: "Order 1" })).toBeTruthy();
  expect(posts).toHaveBeenLastCalledWith("/api/orders", {
    pickup: { lat: 13.02, lng: 80.23 },
    dropoff: { lat: 13.05, lng: 80.25 },
    deadline: "2026-12-23T09:45:00+05:30",
  });
});

it("sends one request for a double click and follows the order to delivered", async () => {
  await openPage();
  openOrder();
  openDriverList();
  let finish: (response: Response) => void = () => {};
  posts.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  fireEvent.click(panel("Order 1").getByRole("button", { name: /D0001/ }));
  press("Assign to D0001");
  press("Assigning…");
  expect(posts.mock.calls).toEqual([["/api/orders/O00001/assign", { driver_id: "D0001", source: "manual" }]]);
  await act(async () => finish(answer(200, {})));

  const offered = order({ status: "assigned", driver_id: "D0001", offer: { assignment_id: 1, expires_at: new Date(Date.now() + 30_000).toISOString() } });
  serverSends(event(2, "order.assigned", offered));
  expect(screen.getByText("Offered to D0001")).toBeTruthy();
  expect(screen.getByText(/s left to answer/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel order" })).toBeNull();
  serverSends(event(3, "order.delivered", order({ status: "delivered", driver_id: "D0001", delivered_sim: "2026-12-23T09:30:00+05:30" })));
  expect(screen.getByText("Delivered at 09:30")).toBeTruthy();
});

it("keeps the panel open on 409, says what happened and drops the driver from the list", async () => {
  await openPage();
  openOrder();
  act(() => map.click({ lat: 13.02, lng: 80.23 }, "D0002"));
  posts.mockResolvedValueOnce(refusal(409, "driver_not_free", "Driver D0002 is not free."));
  press("Assign to D0002");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Driver D0002 is not free. Another dispatcher may have just taken them. Choose another driver.",
  );
  expect((screen.getByRole("button", { name: "Assign" }) as HTMLButtonElement).disabled).toBe(true);
  serverSends(event(2, "order.assigned", order({ id: "O00007", status: "assigned", driver_id: "D0002" })));
  expect(panel("Order 1").queryByRole("button", { name: /D0002/ })).toBeNull();
  expect(panel("Order 1").getByRole("button", { name: /D0001/ })).toBeTruthy();
});

it.each([
  [refusal(409, "driver_offline", "Driver D0001 is offline."), "Driver D0001 is offline. Choose a driver who is online."],
  [refusal(409, "order_not_open", "Order O00001 is not open."), "Order 1 is not open. It may already be assigned or cancelled."],
  [refusal(404, "order_not_found", "No order O00001."), "No order 1. It may be gone after a reset."],
  [refusal(503, "db_down", "Database is down."), "Database is down."],
  [null, "The server did not answer. Check the order before you try again."],
])("explains a failed assignment", async (response, words) => {
  await openPage();
  openOrder();
  openDriverList();
  posts.mockImplementationOnce(() => (response ? Promise.resolve(response) : Promise.reject(new TypeError("offline"))));
  fireEvent.click(panel("Order 1").getByRole("button", { name: /D0001/ }));
  press("Assign to D0001");
  expect((await screen.findByRole("alert")).textContent).toBe(words);
});

it("moves focus into the panel and back to the row on Escape", async () => {
  await openPage();
  const row = screen.getByRole("button", { name: /Order 1(?!\d)/ });
  row.focus();
  fireEvent.click(row);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Order 1" }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Order 1" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /Order 1(?!\d)/ }));
});
