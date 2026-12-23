import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LineString } from "../contract";
import { REFRESH_LINES_MS, useDriverLines } from "./useDriverLines";

const line = (lng: number): LineString => ({ type: "LineString", coordinates: [[lng, 13], [lng, 13.01]] });
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

interface Call {
  url: string;
  signal: AbortSignal;
  reply: (response: Response) => void;
}
let calls: Call[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  // Ignores the abort on purpose: the hook itself must not use a late answer.
  vi.stubGlobal("fetch", (url: string, { signal }: RequestInit) =>
    new Promise<Response>((reply) => calls.push({ url, signal: signal!, reply })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Answers the route and the trail call that started at `from`. */
const reply = (from: number, route: Response, trail: Response) =>
  act(async () => {
    calls[from].reply(route);
    calls[from + 1].reply(trail);
    await vi.advanceTimersByTimeAsync(0);
  });
const ok = (lng: number | null) => answer(200, { line: lng === null ? null : line(lng) });
const open = () =>
  renderHook(({ id, key }) => useDriverLines(id, key), { initialProps: { id: "D0001" as string | null, key: "free" } });

it("reads route and trail at once and every 5 s, one request at a time", async () => {
  const hook = open();
  expect(calls.map(({ url }) => url)).toEqual(["/api/drivers/D0001/route", "/api/drivers/D0001/trail?minutes=30"]);
  expect(hook.result.current.lines.route).toBeUndefined();
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  expect(calls).toHaveLength(2); // the first read is still out
  await reply(0, ok(80), ok(null));
  expect(hook.result.current.lines).toMatchObject({ route: line(80), trail: null, error: null });
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  expect(calls).toHaveLength(4);
});

it("keeps the same object when nothing changed, so the map is not redrawn", async () => {
  const hook = open();
  await reply(0, ok(80), ok(81));
  const first = hook.result.current.lines;
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  await reply(2, ok(80), ok(81));
  expect(hook.result.current.lines).toBe(first);
});

it("reads again at once when the driver's state changes, and drops the running read", async () => {
  const hook = open();
  hook.rerender({ id: "D0001", key: "busy" });
  expect(calls).toHaveLength(4);
  expect(calls[0].signal.aborted).toBe(true);
  await reply(2, ok(82), ok(null));
  await reply(0, ok(70), ok(70));
  expect(hook.result.current.lines.route).toEqual(line(82));
});

it("never shows an answer for another driver", async () => {
  const hook = open();
  await reply(0, ok(80), ok(80));
  hook.rerender({ id: "D0002", key: "free" });
  expect(hook.result.current.lines.route).toBeUndefined();
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  hook.rerender({ id: "D0003", key: "free" });
  await reply(2, ok(90), ok(90)); // the late answer for D0002
  expect(hook.result.current.lines.route).toBeUndefined();
});

it("keeps the last good lines on an error, and retries on request", async () => {
  const hook = open();
  await reply(0, ok(80), ok(81));
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  await reply(2, answer(503, { error: { code: "db_down", message: "Database is down." } }), ok(83));
  expect(hook.result.current.lines).toMatchObject({ route: line(80), trail: line(83), error: "Database is down." });
  act(() => hook.result.current.retry());
  await reply(4, ok(84), ok(83));
  expect(hook.result.current.lines).toMatchObject({ route: line(84), error: null });
});

it("says the server did not answer when it was not reached or sent nonsense", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  const hook = open();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(hook.result.current.lines.error).toBe("The server did not answer.");
  vi.stubGlobal("fetch", async () => answer(200, { line: "nonsense" }));
  await act(() => vi.advanceTimersByTimeAsync(REFRESH_LINES_MS));
  expect(hook.result.current.lines.error).toBe("The server sent a line this page cannot read.");
});

it("stops reading when the driver is closed", async () => {
  const hook = open();
  hook.rerender({ id: null, key: "free" });
  expect(calls[0].signal.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(3 * REFRESH_LINES_MS));
  expect(calls).toHaveLength(2);
});
