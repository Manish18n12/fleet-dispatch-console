import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OfferCard from "./OfferCard";

const point = { lat: 13.06, lng: 80.25 };
const job = { order_id: "O00001", pickup: point, dropoff: point, deadline: "2026-12-23T04:40:00Z", eta: null, delay_min: 0, at_risk: false };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime("2026-12-23T04:00:00Z");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("counts down from the server's expires_at and removes the buttons at zero", () => {
  const onAccept = vi.fn();
  const props = { job, pickupDistanceM: 1200, offline: false, onAccept, onReject: vi.fn() };
  render(<OfferCard {...props} expiresAt="2026-12-23T04:00:30Z" />);
  expect(screen.getByRole("timer").textContent).toBe("30s");
  act(() => void vi.advanceTimersByTime(18_000));
  expect(screen.getByRole("timer").textContent).toBe("12s");
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  expect(onAccept).toHaveBeenCalledOnce();
  act(() => void vi.advanceTimersByTime(12_000));
  expect(screen.queryAllByRole("button")).toEqual([]);
  expect(screen.getByText("Time is up")).toBeTruthy();
});
