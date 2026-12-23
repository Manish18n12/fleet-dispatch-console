import { expect, it } from "vitest";
import { boardPosition } from "./zoneBoards";

const MAP = { width: 1000, height: 700 };
const BOARD = { width: 150, height: 30 };
const place = (left: number, top: number, right: number, bottom: number) =>
  boardPosition({ left, top, right, bottom }, BOARD, MAP);

it("puts a board 8 px left of its zone, in the middle of the visible part", () => {
  expect(place(400, 100, 700, 300)).toEqual({ x: 242, y: 185 });
  expect(place(400, -500, 700, 100)).toEqual({ x: 242, y: 35 });
});

it("pins the board to the map's edge when there is no room on the left", () => {
  expect(place(-200, 100, 700, 300)).toEqual({ x: 12, y: 185 });
});

it("hides the board when less than 40 px of the zone is visible", () => {
  expect(place(400, -500, 700, 39)).toBeNull();
  expect(place(400, 100, 700, 139)).toBeNull();
  expect(place(-300, 100, 0, 300)).toBeNull();
  expect(place(1100, 100, 1400, 300)).toBeNull();
});
