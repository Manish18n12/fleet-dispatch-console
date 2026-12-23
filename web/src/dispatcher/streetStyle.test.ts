import type { StyleSpecification } from "maplibre-gl";
import { expect, it } from "vitest";
import { PALETTE } from "../palette";
import { roadsFirst } from "./streetStyle";

const line = (id: string) => ({ id, type: "line" as const, source: "s", paint: { "line-color": "#fff", "line-width": 2 } });
const style = (...layers: StyleSpecification["layers"]): StyleSpecification => ({ version: 8, sources: {}, layers });

it("recolours roads, keeps their width, and removes clutter", () => {
  const { layers } = roadsFirst(
    style(line("highway_motorway_inner"), line("highway_major_casing"), line("highway_path"), line("road_shield_us")),
  );
  expect(layers.map(({ id }) => id)).toEqual(["highway_motorway_inner", "highway_major_casing"]);
  expect(layers[0].paint).toEqual({ "line-color": PALETTE.road, "line-width": 2 });
  expect(layers[1].paint).toEqual({ "line-color": PALETTE.land, "line-width": 2 });
});

it("leaves layers it does not know alone, and does not need the ones it knows", () => {
  const unknown = line("a_new_layer");
  expect(roadsFirst(style(unknown)).layers).toEqual([unknown]);
  expect(roadsFirst(style()).layers).toEqual([]);
});

it("makes every label slate with a sharp edge, and small place names readable", () => {
  const label = (id: string) => ({
    id, type: "symbol" as const, source: "s",
    layout: { "text-field": "name", "text-transform": "uppercase" as const, "text-size": 10 },
    paint: { "text-color": "#000", "text-halo-blur": 1 },
  });
  const [small, state] = roadsFirst(style(label("label_other"), label("label_state"))).layers;
  expect(small.layout).toEqual({ "text-field": "name", "text-transform": "none", "text-size": 12 });
  expect(state.layout).toEqual(label("label_state").layout);
  expect(small.paint).toMatchObject({ "text-color": PALETTE.slate, "text-halo-blur": 0 });
});
