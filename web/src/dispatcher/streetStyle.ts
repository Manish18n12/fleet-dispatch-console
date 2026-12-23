import type { LineLayerSpecification, StyleSpecification, SymbolLayerSpecification } from "maplibre-gl";
import { PALETTE } from "../palette";

type Layer = StyleSpecification["layers"][number];
type LineColour = NonNullable<LineLayerSpecification["paint"]>["line-color"];

const MINOR_ROAD = "#dfe3e3";
const REMOVED = new Set(["building", "highway_path", "boundary_3", "landuse_residential", "landcover_wood"]);

const MAJOR_ROAD: LineColour = [
  "match", ["get", "class"], ["trunk", "primary"], PALETTE.road, PALETTE["road-small"],
];
const LINE_COLOURS: Record<string, LineColour> = {
  waterway: PALETTE.water,
  highway_minor: MINOR_ROAD,
  highway_major_inner: MAJOR_ROAD,
  highway_major_subtle: MAJOR_ROAD,
  highway_motorway_inner: PALETTE.road,
  highway_motorway_subtle: PALETTE.road,
  highway_motorway_bridge_inner: PALETTE.road,
  tunnel_motorway_inner: PALETTE.road,
};

const LABEL_PAINT = {
  "text-color": PALETTE.slate,
  "text-halo-color": PALETTE.white,
  "text-halo-width": 1,
  "text-halo-blur": 0,
};

/** Names of small places come in capitals of 10 px, which are hard to read. */
function labelLayout({ id, layout }: SymbolLayerSpecification): SymbolLayerSpecification["layout"] {
  return id === "label_other" ? { ...layout, "text-transform": "none", "text-size": 12 } : layout;
}

/**
 * Turns the plain street map into one where the main roads stand out, because drivers are only on roads.
 * Works by layer name and passes over names it does not know, so a change at OpenFreeMap cannot break the page.
 */
export function roadsFirst(style: StyleSpecification): StyleSpecification {
  return { ...style, layers: style.layers.filter(isKept).map(recolour) };
}

/** Road number signs only add clutter here, and their filters fill the console with warnings. */
function isKept({ id }: Layer): boolean {
  return !REMOVED.has(id) && !id.includes("shield");
}

function recolour(layer: Layer): Layer {
  if (layer.type === "background") {
    return { ...layer, paint: { ...layer.paint, "background-color": PALETTE.land } };
  }
  if (layer.type === "fill" && layer.id === "water") {
    return { ...layer, paint: { ...layer.paint, "fill-color": PALETTE.water } };
  }
  if (layer.type === "line") {
    const colour = layer.id.endsWith("_casing") ? PALETTE.land : LINE_COLOURS[layer.id];
    return colour ? { ...layer, paint: { ...layer.paint, "line-color": colour } } : layer;
  }
  if (layer.type === "symbol") {
    return { ...layer, layout: labelLayout(layer), paint: { ...layer.paint, ...LABEL_PAINT } };
  }
  return layer;
}
