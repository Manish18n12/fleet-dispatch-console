"""Write data/road_names.json: the English name of every named road piece in chennai_graph.graphml.

A separate file, so the committed graph (and with it every route and scenario) stays exactly the same. Needs OSMnx;
uses the download that build_graph.py left in .osmnx-cache, or downloads it again. Usage: python scripts/build_names.py
"""
import json
from pathlib import Path

import networkx as nx
import osmnx as ox

from build_graph import EAST, NORTH, OUT, ROAD_CLASSES, ROOT, SOUTH, WEST, highway_filter

NAMES_OUT = OUT.with_name("road_names.json")


def usable_name(tags: dict) -> str | None:
    """English if there is one. Tamil-only names are left out: the page's font has no Tamil letters."""
    for key in ("name:en", "name"):
        value = tags.get(key)
        first = value[0] if isinstance(value, list) else value
        if first and first.isascii():
            return first.strip()
    return None


def download() -> nx.MultiDiGraph:
    ox.settings.cache_folder = str(ROOT / ".osmnx-cache")
    ox.settings.use_cache = True
    ox.settings.useful_tags_way = [*ox.settings.useful_tags_way, "name:en"]
    return ox.graph_from_bbox(
        bbox=(WEST, SOUTH, EAST, NORTH), custom_filter=highway_filter(ROAD_CLASSES["plus_unclassified"]),
        network_type="drive", simplify=True, retain_all=True,
    )


def main() -> None:
    saved = nx.read_graphml(OUT)
    edges = {}
    for u, v, tags in download().edges(data=True):
        if saved.has_edge(str(u), str(v)) and (name := usable_name(tags)):
            edges.setdefault(f"{u} {v}", name)
    names = sorted(set(edges.values()))
    number = {name: i for i, name in enumerate(names)}
    body = {"source": "OpenStreetMap contributors, ODbL", "names": names,
            "edges": {key: number[name] for key, name in sorted(edges.items())}}
    NAMES_OUT.write_text(json.dumps(body, separators=(",", ":"), ensure_ascii=True) + "\n", encoding="utf-8", newline="\n")
    pairs = len({(u, v) for u, v, _ in saved.edges})
    print(f"{NAMES_OUT}: {len(names)} names on {len(edges)} of {pairs} road pieces, {NAMES_OUT.stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    main()
