import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CopilotAnswer, DispatchMessage, Driver, Incident, Order, Suggestions } from "../contract";
import DispatcherApp from "./DispatcherApp";
import type { MapClick } from "./fleetMap";
import { FakeWebSocket } from "./testing/fakeWebSocket";
import { order } from "./testing/orders";

const map = vi.hoisted(() => ({ click: (() => {}) as MapClick, setDrivers: vi.fn(), setIncidents: vi.fn() }));

vi.mock("./fleetMap", () => ({
  FleetMap: class {
    setZones = () => {};
    setFreeByZone = () => {};
    setDrivers = map.setDrivers;
    setPins = () => {};
    setIncidents = map.setIncidents;
    setPanelOpen = () => {};
    setDriverLines = () => {};
    destroy = () => {};
    constructor(_container: HTMLElement, _onBasemap: unknown, onClick: MapClick) {
      map.click = onClick;
    }
  },
}));

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, code: string, message: string) => answer(status, { error: { code, message } });
const posts = vi.fn<(url: string, body: unknown, signal?: AbortSignal | null) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    options?.method === "POST"
      ? posts(url, options.body && JSON.parse(String(options.body)), options.signal)
      : Promise.resolve(answer(200, { type: "FeatureCollection", features: [] })),
  );
  FakeWebSocket.all = [];
  posts.mockReset();
  map.setDrivers.mockReset();
  map.setIncidents.mockReset();
  // Chrome returns a promise here. The page must not treat it as anything.
  Element.prototype.scrollIntoView = (() => Promise.resolve()) as unknown as Element["scrollIntoView"];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const driver = (id: string, more: Partial<Driver> = {}): Driver => ({
  id, name: `Name ${id}`, status: "free", controller: "sim", online: true, loc: { lat: 13.02, lng: 80.23 },
  sim_ts: null, zone_id: null, current_order_id: null, ...more,
});
const incident = (more: Partial<Incident> = {}): Incident => ({
  id: "I00001", driver_id: "D0001", type: "traffic", location_text: "Anna Salai flyover",
  loc: { lat: 13.02, lng: 80.23 }, expected_delay_min: 15, raw_text: "<b>stuck</b> near the flyover",
  source: "llm", sim_ts: "2026-12-23T09:05:00+05:30", affected_order_ids: ["O00001"], ...more,
});
const ranked = (source: Suggestions["source"], slack = 22): Suggestions => ({
  order_id: "O00001",
  source,
  model: source === "llm" ? "openai/gpt-oss-120b" : null,
  suggestions: [
    {
      rank: 1, driver_id: "D0002", eta_to_pickup_min: 6.5, distance_to_pickup_m: 2100,
      deadline_slack_min: slack, reason: "Closest free driver.",
    },
  ],
});

const serverSends = (...messages: DispatchMessage[]) =>
  act(() => messages.forEach((message) => FakeWebSocket.latest.serverSends(message)));
const event = (event_id: number, event_type: string, payload: unknown): DispatchMessage => ({
  type: "event", event_id, event_type, sim_ts: null, payload,
});

async function openPage(orders: Order[] = [order()], incidents: Incident[] = []) {
  render(<DispatcherApp />, { reactStrictMode: true });
  await vi.waitFor(() => expect(FakeWebSocket.all).toHaveLength(1));
  await act(async () => void (await import("./MapCanvas")));
  serverSends(
    { type: "hello", sim_now: "2026-12-23T09:00:00+05:30", speed: 10, paused: true },
    { type: "snapshot", last_event_id: 1, drivers: [driver("D0001"), driver("D0002")], orders, incidents },
  );
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const region = (name: string) => within(screen.getByRole("region", { name }));
const openOrder = () => press(/Order 1(?!\d)/);
const assignButton = () => screen.findByRole("button", { name: "Assign to D0002, suggestion 1" });
const ringed = () =>
  map.setDrivers.mock.lastCall?.[0].features.find((f: { properties: { selected: boolean } }) => f.properties.selected)
    ?.properties.id;

it.each([
  ["llm", "Ranked by: AI", "ai"],
  ["rule", "Ranked by: Nearest driver rule", "rule"],
  ["rule_fallback", "AI did not answer. Ranked by nearest driver.", "rule"],
] as const)("says who ranked (%s), asks once, and assigns with that source", async (source, label, sent) => {
  posts.mockImplementation(async (url) => answer(200, url.endsWith("/suggestions") ? ranked(source) : {}));
  await openPage();
  openOrder();
  const button = await assignButton();
  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getByText("6.5 min to pickup, 2.1 km, 22 spare")).toBeTruthy();
  // Feed messages and renders must not ask again.
  serverSends(event(2, "order.created", order({ id: "O00002" })), { type: "ping" });
  expect(posts.mock.calls.map(([url, body]) => [url, body])).toEqual([["/api/orders/O00001/suggestions", { mode: "ai" }]]);
  await act(async () => void fireEvent.click(button));
  expect(posts.mock.lastCall!.slice(0, 2)).toEqual(["/api/orders/O00001/assign", { driver_id: "D0002", source: sent }]);
});

it("shows lateness, rings the driver under the pointer and keeps the server's words on 409", async () => {
  posts.mockImplementation(async (url) =>
    url.endsWith("/suggestions") ? answer(200, ranked("llm", -3.2)) : refusal(409, "driver_not_free", "Driver D0002 is not free."),
  );
  await openPage();
  openOrder();
  const button = await assignButton();
  expect(screen.getByText("6.5 min to pickup, 2.1 km, 4 late")).toBeTruthy();
  fireEvent.mouseEnter(button.closest("li")!);
  await vi.waitFor(() => expect(ringed()).toBe("D0002"));
  fireEvent.mouseLeave(button.closest("li")!);
  await vi.waitFor(() => expect(ringed()).toBeUndefined());
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("Driver D0002 is not free.");
});

it("shows loading with the manual list usable, then error with Try again, then empty", async () => {
  let finish: (response: Response) => void = () => {};
  posts.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await openPage();
  openOrder();
  expect(screen.getByText(/up to 25 seconds/)).toBeTruthy();
  press("Choose another driver");
  expect(region("Order 1").getByRole("list", { name: "Free drivers" })).toBeTruthy();
  await vi.waitFor(() => expect(posts).toHaveBeenCalledTimes(1));
  await act(async () => finish(refusal(503, "db_down", "Database is down.")));
  expect(screen.getByRole("alert").textContent).toContain("No suggestions. Database is down.");
  posts.mockResolvedValueOnce(answer(200, { order_id: "O00001", source: "rule", suggestions: [] }));
  press("Try again");
  expect((await screen.findAllByText("No free driver is online.")).length).toBe(1);
});

it("cancels the question on close and drops the late answer", async () => {
  let finish: (response: Response) => void = () => {};
  posts.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await openPage();
  openOrder();
  await vi.waitFor(() => expect(posts).toHaveBeenCalledTimes(1));
  press("Close");
  expect(posts.mock.calls[0][2]!.aborted).toBe(true);
  await act(async () => finish(answer(200, ranked("llm"))));
  posts.mockReturnValueOnce(new Promise(() => {}));
  openOrder();
  expect(screen.queryByText("Ranked by: AI")).toBeNull();
});

const reply = (more: Partial<CopilotAnswer> = {}): CopilotAnswer => ({
  answer: "D0001 will be late with O00001. D0009 and O00009 too. <img src=x>",
  ids: { drivers: ["D0001", "D0009"], orders: ["O00001"], zones: [] },
  tool_calls: [{ name: "orders_at_risk", args: {} }],
  source: "llm",
  sim_now: "2026-12-23T09:13:36+05:30",
  ...more,
});
const ask = (question: string) => {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: question } });
  press("Ask");
};

it("links only listed and known IDs, keeps answers when closed, and opens what was linked", async () => {
  posts.mockResolvedValue(answer(200, reply()));
  await openPage();
  press("Copilot");
  ask("Who is late?");
  const log = () => within(screen.getByRole("log", { name: "Answers" }));
  expect(await log().findByRole("button", { name: "D0001" })).toBeTruthy();
  expect(log().queryByRole("button", { name: "D0009" })).toBeNull();
  expect(log().queryByRole("button", { name: /O00009|Order 9/ })).toBeNull();
  expect(log().getByText("From live data at 09:13:36. Looked up: late orders.")).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
  expect((screen.getByLabelText("Your question") as HTMLInputElement).value).toBe("");
  press("Close");
  press("Copilot");
  fireEvent.click(log().getByRole("button", { name: "Order 1" }));
  expect(screen.getByRole("region", { name: "Order 1" })).toBeTruthy();
});

it("keeps the question when the server does not answer, and labels the fallback and a refusal", async () => {
  await openPage();
  press("Copilot");
  posts.mockRejectedValueOnce(new TypeError("offline"));
  ask("Who is late?");
  expect((await screen.findByRole("alert")).textContent).toBe("The server did not answer. Your question is still here.");
  expect((screen.getByLabelText("Your question") as HTMLInputElement).value).toBe("Who is late?");

  posts.mockResolvedValueOnce(answer(200, reply({ source: "rule_fallback", answer: "1 order." })));
  press("Ask");
  expect(await screen.findByText("The AI was not available. A simple rule answered.")).toBeTruthy();
  posts.mockResolvedValueOnce(
    answer(200, reply({ source: "rejected", answer: "I couldn't answer that from live data.", tool_calls: [] })),
  );
  ask("Tell me a joke");
  expect(await screen.findByText("I couldn't answer that from live data.")).toBeTruthy();
  expect(screen.getByText("Asked at 09:13:36.")).toBeTruthy();
});

it("shows incidents newest first and one with the raw note as text", async () => {
  await openPage(
    [order({ status: "assigned", driver_id: "D0001", eta: "2026-12-23T09:30:00+05:30", delay_min: 15 })],
    [incident(), incident({ id: "I00002", source: "rule", sim_ts: "2026-12-23T09:08:00+05:30", affected_order_ids: [] })],
  );
  press("Incidents 2");
  const rows = region("Incidents").getAllByRole("button", { name: /^I0000/ });
  expect(rows.map((row) => row.textContent!.slice(0, 6))).toEqual(["I00002", "I00001"]);
  fireEvent.click(rows[1]);
  const detail = region("Incident I00001");
  expect(detail.getByText("“<b>stuck</b> near the flyover”")).toBeTruthy();
  expect(detail.getByText("AI")).toBeTruthy();
  expect(detail.getByText("Expected 09:30")).toBeTruthy();
  expect(detail.getByText("+15 min")).toBeTruthy();
  press("All incidents");
  fireEvent.click(region("Incidents").getByRole("button", { name: /^I00002/ }));
  expect(screen.getByText("Keyword rule, the AI was not available")).toBeTruthy();
});

it("says a new incident arrived without moving focus, and moves the delayed order to Will be late", async () => {
  await openPage([order({ status: "assigned", driver_id: "D0001", eta: "2026-12-23T09:30:00+05:30" })]);
  expect(screen.getByRole("list", { name: "On time" })).toBeTruthy();
  // Not the order row: it moves to another list, which is a new element.
  const create = screen.getByRole("button", { name: "Create order" });
  create.focus();
  const update = {
    order_id: "O00001", old_eta: "2026-12-23T09:30:00+05:30", new_eta: "2026-12-23T09:50:00+05:30",
    delay_min: 20, incident_id: "I00001",
  };
  const messages = [
    event(2, "incident.created", incident({ expected_delay_min: 20 })),
    event(3, "order.eta_updated", update),
  ];
  serverSends(...messages, ...messages);
  expect(within(screen.getByRole("list", { name: "Will be late" })).getByRole("button").textContent).toContain(
    "Delayed by I00001",
  );
  expect(document.activeElement).toBe(create);
  expect(screen.getByRole("button", { name: "Incidents 1" })).toBeTruthy();
  expect(screen.getByText("New incident: Traffic, reported by D0001.")).toBeTruthy();
  expect(map.setIncidents.mock.lastCall![0]).toHaveLength(1);
  press("Show");
  expect(screen.getByRole("region", { name: "Incident I00001" })).toBeTruthy();
  press("Close");
  expect(screen.queryByText(/New incident/)).toBeNull();
});

it("opens an incident from a click on its board", async () => {
  await openPage([], [incident()]);
  act(() => map.click({ lat: 13.02, lng: 80.23 }, null, null, "I00001"));
  expect(screen.getByRole("region", { name: "Incident I00001" })).toBeTruthy();
});
