import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import JobCard from "./JobCard";
import type { LegView } from "./vehicle";

const point = { lat: 13.06, lng: 80.25 };
const job = {
  order_id: "O00001", pickup: point, dropoff: point, deadline: "2026-12-23T04:10:00Z",
  eta: "2026-12-23T04:00:00Z", delay_min: 0, at_risk: false,
};
const driving = (remaining_m: number): LegView => ({ state: "driving", remaining_m, progress: 0.5 });
const onPickedUp = vi.fn();
const onDelivered = vi.fn();
const card = (more: Partial<Parameters<typeof JobCard>[0]> = {}) => (
  <JobCard phase="to_pickup" job={job} leg={driving(2000)} onPickedUp={onPickedUp} onDelivered={onDelivered} {...more} />
);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const buttons = () => screen.getAllByRole("button").map((button) => button.textContent);

beforeEach(() => [onPickedUp, onDelivered].forEach((mock) => mock.mockReset()));
afterEach(cleanup);

it("asks before an early pickup and sends the step only after a yes", () => {
  render(card());
  press("Picked up");
  expect(screen.getByText("Still 2.0 km away. Picked up anyway?")).toBeTruthy();
  expect(onPickedUp).not.toHaveBeenCalled();
  press("Yes, picked up");
  expect(onPickedUp).toHaveBeenCalledOnce();
});

it("turns a double tap into nothing: the second tap lands on Go back", () => {
  render(card());
  const pressed = screen.getByRole("button", { name: "Picked up" });
  fireEvent.click(pressed);
  expect(pressed.textContent).toBe("Go back");
  expect(buttons()).toEqual(["Yes, picked up", "Go back"]); // last, so it stays at the bottom of the dock
  fireEvent.click(pressed);
  expect(buttons()).toEqual(["Picked up"]);
  expect(onPickedUp).not.toHaveBeenCalled();
});

it("asks in the drop-off words on the second step", () => {
  render(card({ phase: "to_dropoff", leg: driving(101) }));
  press("Delivered");
  expect(screen.getByText("Still 101 m away. Delivered anyway?")).toBeTruthy();
  press("Yes, delivered");
  expect(onDelivered).toHaveBeenCalledOnce();
});

it.each(["loading", "failed"] as const)("asks when the route is %s, because the distance is not known", (state) => {
  render(card({ leg: { state, remaining_m: 0, progress: 0 } }));
  press("Picked up");
  expect(screen.getByText("The distance is not known. Picked up anyway?")).toBeTruthy();
  expect(onPickedUp).not.toHaveBeenCalled();
});

it.each([
  ["100 m away", driving(100)],
  ["arrived", { state: "arrived", remaining_m: 0, progress: 1 } as LegView],
])("does not ask when %s", (_, leg) => {
  render(card({ leg }));
  press("Picked up");
  expect(onPickedUp).toHaveBeenCalledOnce();
});

it("says that the expected time is the delivery, also on the way to the pickup", () => {
  render(card());
  expect(screen.getByText("Delivery").nextSibling!.textContent).toBe("expected 09:30");
});

it("says on the cap where the driver has arrived", () => {
  const leg: LegView = { state: "arrived", remaining_m: 0, progress: 1 };
  const { rerender } = render(card({ leg }));
  expect(screen.getByRole("heading").textContent).toBe("At the pickup");
  rerender(card({ leg, phase: "to_dropoff" }));
  expect(screen.getByRole("heading").textContent).toBe("At the drop-off");
});

it("reads the question out once, not every time the distance changes", () => {
  const { rerender } = render(card());
  press("Picked up");
  const spoken = screen.getByRole("alert").textContent;
  expect(spoken).toBeTruthy();
  rerender(card({ leg: driving(1500) }));
  expect(screen.getByText("Still 1.5 km away. Picked up anyway?").closest("[role]")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(spoken);
});

it("closes the question when the step changes", () => {
  const { rerender } = render(card());
  press("Picked up");
  rerender(card({ phase: "to_dropoff" }));
  expect(buttons()).toEqual(["Delivered"]);
});

it("says late in words, and shows the delay", () => {
  render(card({ job: { ...job, at_risk: true, eta: "2026-12-23T04:22:00Z", delay_min: 15 } }));
  expect(screen.getByText("Late, delivery expected 09:52")).toBeTruthy();
  expect(screen.queryByText("Delivery")).toBeNull();
  expect(screen.getByText("Delay").nextSibling!.textContent).toBe("15 min");
});

it("shows the short order number", () => {
  const { container } = render(card());
  expect(container.textContent).toContain("Order1Deliver by");
  expect(container.textContent).not.toContain("O00001");
});
