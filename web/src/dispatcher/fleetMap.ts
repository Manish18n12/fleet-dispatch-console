import {
  AttributionControl,
  Map as MapLibreMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type OverscaledTileID,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 ships its worker as a separate module; this makes Vite bundle it in dev and in the build.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { ZoneCollection } from "../contract";
import { PALETTE } from "../palette";
import { MARKER_GRID, MARKERS, type MarkerName, type ShapePart } from "../shapes";
import type { DriverFeatures } from "./fleet";
import { roadsFirst } from "./streetStyle";
import { TileRetry, type TileRef } from "./tileRetry";
import { ZoneBoards, type FreeByZone } from "./zoneBoards";

setWorkerUrl(workerUrl);

export type BasemapStatus = "loading" | "ready" | "failed";

/** OpenFreeMap: free, no key. Its attribution comes with the tiles and is shown by the map. */
const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const BASEMAP_TIMEOUT_MS = 10_000;
/** The map starts with this, so zones and drivers never wait for the internet. */
const PLAIN_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "plain-background", type: "background", paint: { "background-color": PALETTE.land } }],
};
const CHENNAI: [number, number, number, number] = [80.17, 12.89, 80.32, 13.16];
const ZONES = "fleet-zones";
const DRIVERS = "fleet-drivers";
/** Which marker is on top where drivers overlap: the last one. */
const DRAW_ORDER: MarkerName[] = ["offline", "free", "busy-unknown", "busy", "offered"];
/** Markers are drawn at twice their size, so they stay sharp on dense screens. */
const MARKER_PIXEL_RATIO = 2;

type StreetMapEvent = { sourceId: string } | { sourceId: string; tile: { tileID: OverscaledTileID } };

function isStreetMapEvent(event: object): event is StreetMapEvent {
  return "sourceId" in event && event.sourceId !== ZONES && event.sourceId !== DRIVERS;
}

function tileOf(event: StreetMapEvent): TileRef | null {
  if (!("tile" in event) || !event.tile) return null;
  const { key, canonical } = event.tile.tileID;
  return { sourceId: event.sourceId, key, canonical };
}

/** Everything that touches MapLibre. React only creates it, hands it data and destroys it. */
export class FleetMap {
  private map: MapLibreMap;
  private zones: ZoneCollection = { type: "FeatureCollection", features: [] };
  private boards: ZoneBoards;
  private drivers: DriverFeatures = { type: "FeatureCollection", features: [] };
  private driversBusy = false;
  private basemapRequest: AbortController | null = null;
  private tileRetry: TileRetry;

  constructor(
    container: HTMLElement,
    private onBasemap: (status: BasemapStatus) => void,
  ) {
    this.map = new MapLibreMap({
      container,
      style: PLAIN_STYLE,
      bounds: CHENNAI,
      fitBoundsOptions: { padding: 24 },
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      // Markers are placed again on every frame; a fade would make them flicker.
      fadeDuration: 0,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new AttributionControl({ compact: false }), "bottom-right");
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    this.map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    this.boards = new ZoneBoards(container, (lng, lat) => this.map.project([lng, lat]));
    this.map.on("move", () => this.boards.place());
    // Fires for the plain style and again for the street map style, which starts without our layers.
    this.map.on("style.load", () => this.addOverlay());
    this.tileRetry = new TileRetry(({ sourceId, canonical }) => {
      if (this.map.getSource(sourceId)) this.map.refreshTiles(sourceId, [canonical]);
    }, onBasemap);
    this.watchTiles();
    void this.loadBasemap();
  }

  async loadBasemap(): Promise<void> {
    this.basemapRequest?.abort();
    const request = new AbortController();
    this.basemapRequest = request;
    this.onBasemap("loading");
    this.tileRetry.forget();
    const timeout = setTimeout(() => request.abort(), BASEMAP_TIMEOUT_MS);
    try {
      const response = await fetch(BASEMAP_STYLE_URL, { signal: request.signal });
      if (!response.ok) throw new Error(`Street map style answered ${response.status}`);
      this.map.setStyle(roadsFirst(await response.json()), { diff: false });
    } catch {
      // A newer request or a closed page also lands here; only the current one may report.
      if (this.basemapRequest === request) this.onBasemap("failed");
    } finally {
      clearTimeout(timeout);
    }
  }

  setZones(zones: ZoneCollection): void {
    this.zones = zones;
    this.source(ZONES)?.setData(zones).catch(ignoreRemovedSource);
    this.boards.setZones(zones);
  }

  setFreeByZone(free: FreeByZone): void {
    this.boards.setFree(free);
  }

  /** Skips a frame while the last one is still being prepared, so a slow laptop never builds a queue. */
  setDrivers(drivers: DriverFeatures): void {
    this.drivers = drivers;
    const source = this.source(DRIVERS);
    if (!source || this.driversBusy) return;
    this.driversBusy = true;
    source
      .setData(drivers)
      .catch(ignoreRemovedSource)
      .finally(() => (this.driversBusy = false));
  }

  destroy(): void {
    const request = this.basemapRequest;
    this.basemapRequest = null;
    request?.abort();
    this.tileRetry.forget();
    this.boards.remove();
    this.map.remove();
  }

  private source(id: string): GeoJSONSource | undefined {
    return this.map.getSource<GeoJSONSource>(id);
  }

  private watchTiles(): void {
    this.map.on("error", (event) => {
      if (!isStreetMapEvent(event)) return console.error(event.error);
      const tile = tileOf(event);
      if (tile) this.tileRetry.tileFailed(tile);
      else this.onBasemap("failed");
    });
    this.map.on("sourcedata", (event) => {
      const tile = isStreetMapEvent(event) && tileOf(event);
      if (tile) this.tileRetry.tileLoaded(tile);
    });
  }

  private addOverlay(): void {
    this.driversBusy = false; // an update the old style was preparing is gone with it
    this.map.addSource(ZONES, { type: "geojson", data: this.zones });
    this.map.addSource(DRIVERS, { type: "geojson", data: this.drivers });
    this.map.addLayer({
      id: "fleet-zone-line",
      type: "line",
      source: ZONES,
      paint: { "line-color": PALETTE.slate, "line-width": 1.5 },
    });
    for (const name of DRAW_ORDER) {
      this.map.addImage(name, drawMarker(MARKERS[name]), { pixelRatio: MARKER_PIXEL_RATIO });
    }
    this.map.addLayer({
      id: "fleet-driver-markers",
      type: "symbol",
      source: DRIVERS,
      layout: {
        "icon-image": ["get", "marker"],
        "icon-rotate": ["get", "heading"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "symbol-sort-key": ["index-of", ["get", "marker"], ["literal", DRAW_ORDER]],
      },
    });
  }
}

function drawMarker(parts: ShapePart[]): ImageData {
  const size = MARKER_GRID * MARKER_PIXEL_RATIO;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.scale(MARKER_PIXEL_RATIO, MARKER_PIXEL_RATIO);
  context.lineJoin = "round";
  for (const { path, fill, stroke, strokeWidth } of parts) {
    const shape = new Path2D(path);
    if (fill) {
      context.fillStyle = fill;
      context.fill(shape);
    }
    if (stroke && strokeWidth) {
      context.strokeStyle = stroke;
      context.lineWidth = strokeWidth;
      context.stroke(shape);
    }
  }
  return context.getImageData(0, 0, size, size);
}

/** An update still running when the map is closed or restyled is refused; there is nothing left to draw. */
function ignoreRemovedSource(): void {}
