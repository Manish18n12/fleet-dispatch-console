import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { coveredEdges, fitPadding, moveMs } from "./mapFrame";

it("knows how far the header and the left panel reach over the map", () => {
  expect(coveredEdges(false)).toEqual({ top: 64, right: 0, bottom: 0, left: 336 });
});

it("adds the right panel only while it is open", () => {
  expect(coveredEdges(true)).toEqual({ top: 64, right: 336, bottom: 0, left: 336 });
});

it("keeps the zones a margin inside the free part of the map", () => {
  expect(fitPadding(false)).toEqual({ top: 80, right: 16, bottom: 16, left: 352 });
  expect(fitPadding(true)).toEqual({ top: 80, right: 352, bottom: 16, left: 352 });
});

it("uses the gap of the theme, so the map and the panels agree", () => {
  const gap = Number(/--gap-panel: (\d+)px/.exec(readFileSync("src/theme.css", "utf8"))![1]);
  expect(coveredEdges(false).left).toBe(320 + 2 * gap);
  expect(coveredEdges(false).top).toBe(48 + 2 * gap);
});

it("moves the map within 200 ms, or at once with reduced motion", () => {
  expect(moveMs(false)).toBeLessThanOrEqual(200);
  expect(moveMs(true)).toBe(0);
});

it("slides a panel in only when motion is allowed, with transform and opacity, within 200 ms", () => {
  const css = readFileSync("src/dispatcher/orders.css", "utf8").replace(/\r\n/g, "\n");
  const guarded = /@media \(prefers-reduced-motion: no-preference\) \{\n {2}\.dispatcher \.panel-slot \{\n {4}animation: panel-in (\d+)ms/;
  expect(Number(guarded.exec(css)![1])).toBeLessThanOrEqual(200);
  expect(css.match(/animation:/g)).toHaveLength(1);
  expect(/@keyframes panel-in \{\n {2}from \{\n {4}opacity: 0;\n {4}transform: translateX\(\d+px\);\n {2}\}\n\}/.test(css)).toBe(true);
});
