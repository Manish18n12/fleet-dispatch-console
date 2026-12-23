"""Build the Chennai driving graph and save it to data/chennai_graph.graphml.

Needs internet (OpenStreetMap via OSMnx). Run once; the output file is committed so
nobody else has to. Usage:

    python scripts/build_graph.py [--classes main|plus_unclassified|plus_residential] [--no-geometry]
"""
import argparse
from pathlib import Path

import osmnx as ox

NORTH, SOUTH, EAST, WEST = 13.15, 12.90, 80.30, 80.19
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "chennai_graph.graphml"

MAIN = ["motorway", "trunk", "primary", "secondary", "tertiary"]
ROAD_CLASSES = {
    "main": MAIN,
    "plus_unclassified": MAIN + ["unclassified"],
    "plus_residential": MAIN + ["unclassified", "residential"],
}
# Why only these: every other attribute makes the committed file bigger and nothing reads it.
KEEP_EDGE = {"length", "highway", "geometry"}
KEEP_NODE = {"x", "y"}


def highway_filter(classes: list[str]) -> str:
    names = classes + [f"{c}_link" for c in classes if c in MAIN]
    return '["highway"~"^(' + "|".join(names) + ')$"]'


def first_highway(value: object) -> str:
    # OSMnx merges parallel ways, so highway can be a list; one value is enough for a speed class.
    return str(value[0] if isinstance(value, list) else value)


def slim(graph, keep_geometry: bool) -> None:
    for _, data in graph.nodes(data=True):
        for key in [k for k in data if k not in KEEP_NODE]:
            del data[key]
    keep = KEEP_EDGE if keep_geometry else KEEP_EDGE - {"geometry"}
    for _, _, data in graph.edges(data=True):
        for key in [k for k in data if k not in keep]:
            del data[key]
        data["highway"] = first_highway(data["highway"])
        data["length"] = round(float(data["length"]), 1)
    graph.graph.clear()
    graph.graph["crs"] = "EPSG:4326"


def build(classes: list[str], keep_geometry: bool, overpass_url: str | None):
    ox.settings.cache_folder = str(ROOT / ".osmnx-cache")
    ox.settings.use_cache = True
    if overpass_url:
        ox.settings.overpass_url = overpass_url
    graph = ox.graph_from_bbox(
        bbox=(WEST, SOUTH, EAST, NORTH),
        custom_filter=highway_filter(classes),
        network_type="drive",
        simplify=True,
        retain_all=True,
    )
    graph = ox.truncate.largest_component(graph, strongly=True)
    slim(graph, keep_geometry)
    return graph


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--classes", choices=list(ROAD_CLASSES), default="plus_unclassified")
    parser.add_argument("--no-geometry", action="store_true")
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--overpass-url", help="e.g. https://overpass.kumi.systems/api if the default server is busy")
    args = parser.parse_args()

    graph = build(ROAD_CLASSES[args.classes], keep_geometry=not args.no_geometry, overpass_url=args.overpass_url)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    ox.save_graphml(graph, args.out)
    size_mb = args.out.stat().st_size / 1e6
    print(f"{args.out}: {graph.number_of_nodes()} nodes, {graph.number_of_edges()} edges, {size_mb:.1f} MB")


if __name__ == "__main__":
    main()
