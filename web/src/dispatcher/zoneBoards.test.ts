import { expect, it } from "vitest";
import { boardPosition } from "./zoneBoards";

const MAP = { width: 1000, height: 700 };
const BOARD = { width: 120, height: 24 };
const place = (left: number, top: number, right: number, bottom: number) =>
  boardPosition({ left, top, right, bottom }, BOARD, MAP);

it("puts a board inside the top left corner of its zone", () => {
  expect(place(400, 100, 700, 300)).toEqual({ x: 406, y: 106 });
});

it("keeps the board on the map when the zone starts outside it", () => {
  expect(place(-200, -500, 700, 300)).toEqual({ x: 6, y: 6 });
});

it("hides the board when the visible part of the zone cannot hold it", () => {
  expect(place(400, -500, 700, 35)).toBeNull();
  expect(place(400, 100, 700, 135)).toBeNull();
  expect(place(400, 100, 531, 300)).toBeNull();
  expect(place(1100, 100, 1400, 300)).toBeNull();
});
