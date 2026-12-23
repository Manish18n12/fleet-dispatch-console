import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TileRetry, type TileRef } from "./tileRetry";

const tile = (key: string): TileRef => ({ sourceId: "streets", key, canonical: { x: 740, y: 475, z: 10 } });
const A = tile("a");
const B = tile("b");
const askAgain = vi.fn();
const onStatus = vi.fn();
let retry: TileRetry;

beforeEach(() => {
  vi.useFakeTimers();
  [askAgain, onStatus].forEach((mock) => mock.mockReset());
  retry = new TileRetry(askAgain, onStatus);
});
afterEach(() => void vi.useRealTimers());

function failAndWaitForRetry(waitMs: number) {
  askAgain.mockClear();
  retry.tileFailed(A);
  vi.advanceTimersByTime(waitMs - 1);
  expect(askAgain).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(askAgain.mock.calls).toEqual([[A]]);
}

it("asks again after 1, 3 and 10 seconds, then says failed and stops", () => {
  [1000, 3000, 10_000].forEach(failAndWaitForRetry);
  expect(onStatus).not.toHaveBeenCalled();
  askAgain.mockClear();
  retry.tileFailed(A);
  expect(onStatus.mock.calls).toEqual([["failed"]]);
  vi.advanceTimersByTime(60_000);
  expect(askAgain).not.toHaveBeenCalled();
});

it("is ready only when no tile is missing any more", () => {
  retry.tileFailed(A);
  retry.tileLoaded(B);
  expect(onStatus).not.toHaveBeenCalled();
  retry.tileLoaded(A);
  expect(onStatus.mock.calls).toEqual([["ready"]]);
});

it("counts the failures of each tile apart, and from zero once a tile has come", () => {
  failAndWaitForRetry(1000);
  retry.tileFailed(B);
  vi.advanceTimersByTime(1000);
  expect(askAgain).toHaveBeenLastCalledWith(B);
  retry.tileLoaded(A);
  failAndWaitForRetry(1000);
});

it("forgets missing tiles and planned retries", () => {
  retry.tileFailed(A);
  retry.forget();
  vi.advanceTimersByTime(60_000);
  expect(askAgain).not.toHaveBeenCalled();
  retry.tileLoaded(B);
  expect(onStatus.mock.calls).toEqual([["ready"]]);
  failAndWaitForRetry(1000);
});

it("stays failed when the list of tiles did not load, until the map is loaded again", () => {
  retry.sourceFailed();
  retry.tileLoaded(B); // from another source
  expect(onStatus.mock.calls).toEqual([["failed"]]);
  retry.forget();
  retry.tileLoaded(A);
  expect(onStatus).toHaveBeenLastCalledWith("ready");
});
