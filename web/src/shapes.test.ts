import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PALETTE } from "./palette";
import { CAP_MARKS, MARKERS } from "./shapes";

it("gives every state its own outline, so the map works without colour", () => {
  const outlines = Object.values(MARKERS).map((parts) => parts.map(({ path }) => path).join("|"));
  expect(outlines).toHaveLength(7);
  expect(new Set(outlines).size).toBe(7);
  expect(new Set(Object.values(CAP_MARKS)).size).toBe(3);
});

it("draws with the same colours as the style sheet", () => {
  const css = readFileSync("src/theme.css", "utf8");
  for (const [name, value] of Object.entries(PALETTE)) expect(css).toContain(`--${name}: ${value};`);
});
