import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 ships its worker as a separate module; this makes Vite bundle it in dev and in the build.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { ZoneCollection } from "../contract";
import type { DriverFeatures } from "./fleet";
import { OFFLINE_OPACITY, STATUS_COLOURS } from "./palette";

setWorkerUrl(workerUrl);

export type BasemapStatus = "loading" | "ready" | "failed";

/** OpenFreeMap: free, no key. Its attribution comes with the tiles and is shown by the map. */
const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const BASEMAP_TIMEOUT_MS = 10_000;
/** The map starts with this, so zones and drivers never wait for the internet. */
const PLAIN_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "plain-background", type: "background", paint: { "background-color": "#eceeed" } }],
};
const CHENNAI: [number, number, number, number] = [80.17, 12.89, 80.32, 13.16];
const INK = "#26343c";
const ZONES = "fleet-zones";
const DRIVERS = "fleet-drivers";

/** Everything that touches MapLibre. React only creates it, hands it data and destroys it. */
export class FleetMap {
  private map: MapLibreMap;
  private zones: ZoneCollection = { type: "FeatureCollection", features: [] };
  private zoneLabels: Marker[] = [];
  private drivers: DriverFeatures = { type: "FeatureCollection", features: [] };
  private driversBusy = false;
  private basemapRequest: AbortController | null = null;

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
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new AttributionControl({ compact: false }), "bottom-right");
    this.map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    this.map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    // Fires for the plain style and again for the street map style, which starts without our layers.
    this.map.on("style.load", () => this.addOverlay());
    this.watchTiles();
    void this.loadBasemap();
  }

  async loadBasemap(): Promise<void> {
    this.basemapRequest?.abort();
    const request = new AbortController();
    this.basemapRequest = request;
    this.onBasemap("loading");
    const timeout = setTimeout(() => request.abort(), BASEMAP_TIMEOUT_MS);
    try {
      const response = await fetch(BASEMAP_STYLE_URL, { signal: request.signal });
      if (!response.ok) throw new Error(`Street map style answered ${response.status}`);
      this.map.setStyle(withoutRoadShields(await response.json()), { diff: false });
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
    this.zoneLabels.forEach((label) => label.remove());
    this.zoneLabels = zones.features.map((zone) =>
      new Marker({ element: zoneLabel(zone.properties.name), anchor: "top-right" })
        .setLngLat(topLeft(zone.geometry.coordinates[0]))
        .addTo(this.map),
    );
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
    this.map.remove();
  }

  private source(id: string): GeoJSONSource | undefined {
    return this.map.getSource<GeoJSONSource>(id);
  }

  private watchTiles(): void {
    const isStreetMap = (event: object) =>
      "sourceId" in event && event.sourceId !== ZONES && event.sourceId !== DRIVERS;
    this.map.on("error", (event) => {
      if (isStreetMap(event)) this.onBasemap("failed");
      else console.error(event.error);
    });
    this.map.on("sourcedata", (event) => {
      if (event.tile && isStreetMap(event)) this.onBasemap("ready");
    });
  }

  private addOverlay(): void {
    this.driversBusy = false; // an update the old style was preparing is gone with it
    this.map.addSource(ZONES, { type: "geojson", data: this.zones });
    this.map.addSource(DRIVERS, { type: "geojson", data: this.drivers });
    this.map.addLayer({
      id: "fleet-zone-fill",
      type: "fill",
      source: ZONES,
      paint: { "fill-color": INK, "fill-opacity": 0.05 },
    });
    this.map.addLayer({
      id: "fleet-zone-line",
      type: "line",
      source: ZONES,
      paint: { "line-color": INK, "line-opacity": 0.6, "line-width": 1.5, "line-dasharray": [4, 2] },
    });
    const opacity: ExpressionSpecification = ["case", ["get", "online"], 1, OFFLINE_OPACITY];
    const { free, offered, busy } = STATUS_COLOURS;
    this.map.addLayer({
      id: "fleet-driver-dots",
      type: "circle",
      source: DRIVERS,
      layout: { "circle-sort-key": ["case", ["get", "online"], 1, 0] },
      paint: {
        "circle-color": ["match", ["get", "status"], "offered", offered, "busy", busy, free],
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 12, 6.5, 15, 10],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
        "circle-opacity": opacity,
        "circle-stroke-opacity": opacity,
      },
    });
  }
}

/** Road number signs only add clutter here, and their filters fill the console with warnings. */
function withoutRoadShields(style: StyleSpecification): StyleSpecification {
  return { ...style, layers: style.layers.filter((layer) => !layer.id.includes("shield")) };
}

/** HTML instead of a map text layer: map text needs fonts from the internet, and zones must work offline. */
function zoneLabel(name: string): HTMLElement {
  const element = document.createElement("div");
  element.className = "zone-label";
  element.textContent = name;
  return element;
}

/** Labels sit just outside this corner, so they never cover a driver inside the zone. */
function topLeft(ring: [number, number][]): [number, number] {
  return [Math.min(...ring.map(([lng]) => lng)), Math.max(...ring.map(([, lat]) => lat))];
}

/** An update still running when the map is closed or restyled is refused; there is nothing left to draw. */
function ignoreRemovedSource(): void {}
