import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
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
import type { Incident, LatLng, LineString, ZoneCollection } from "../contract";
import { PALETTE } from "../palette";
import { prefersReducedMotion } from "../reducedMotion";
import { MARKER_GRID, MARKERS, SELECTED_RING, type MarkerName, type ShapePart } from "../shapes";
import type { Point } from "geojson";
import type { DriverFeatures } from "./fleet";
import { INCIDENT_WORDS } from "./incidentStore";
import { coveredEdges, fitPadding, moveMs } from "./mapFrame";
import { nearestTo } from "./nearest";
import { roadsFirst } from "./streetStyle";
import { TileRetry, type TileRef } from "./tileRetry";
import { boardZoneId, ZoneBoards, type FreeByZone } from "./zoneBoards";
import { boundsOf, sharedBorders } from "./zoneGeometry";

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
/** The sea, rivers and lakes in the street map style. */
const WATER_LAYER = "water";
const DRIVERS = "fleet-drivers";
const DRIVER_LAYER = "fleet-driver-markers";
const RING = "selected-ring";
const ROUTE = "fleet-driver-route";
const TRAIL = "fleet-driver-trail";
/** How far from a marker a click still counts as a click on it. */
const HIT_PX = 6;
/** Which marker is on top where drivers overlap: the last one. */
const DRAW_ORDER: MarkerName[] = ["offline", "free", "busy-unknown", "busy", "offered", "late-unknown", "late"];
/** Markers are drawn at twice their size, so they stay sharp on dense screens. */
const MARKER_PIXEL_RATIO = 2;

/** A named point of an order, drawn on the map. */
export interface Pin {
  at: LatLng;
  label: string;
}

/** Up and to the right of the place, so the marker of the driver who reported it stays visible. */
const INCIDENT_OFFSET_PX: [number, number] = [6, -6];

/** A click on the map, with the driver under it, or the zone or incident whose board it hit. */
export type MapClick = (at: LatLng, driverId: string | null, zoneId: string | null, incidentId: string | null) => void;

/** The open driver's planned path and recent movement. Null or undefined draws nothing. */
export interface MapLines {
  route: LineString | null | undefined;
  trail: LineString | null | undefined;
}

type StreetMapEvent = { sourceId: string } | { sourceId: string; tile: { tileID: OverscaledTileID } };

function isStreetMapEvent(event: object): event is StreetMapEvent {
  return "sourceId" in event && event.sourceId !== ZONES && event.sourceId !== DRIVERS;
}

function tileOf(event: StreetMapEvent): TileRef | null {
  if (!("tile" in event) || !event.tile) return null;
  const { key, canonical } = event.tile.tileID;
  return { sourceId: event.sourceId, key, canonical };
}

function borderLines(zones: ZoneCollection) {
  return { type: "MultiLineString" as const, coordinates: sharedBorders(zones) };
}

/** Everything that touches MapLibre. React only creates it, hands it data and destroys it. */
export class FleetMap {
  private map: MapLibreMap;
  private zones: ZoneCollection = { type: "FeatureCollection", features: [] };
  private boards: ZoneBoards;
  private drivers: DriverFeatures = { type: "FeatureCollection", features: [] };
  private driversBusy = false;
  private lines: MapLines = { route: null, trail: null };
  private basemapRequest: AbortController | null = null;
  private tileRetry: TileRetry;
  private basemapFailed = false;
  private pins: Marker[] = [];
  private incidents: Marker[] = [];
  private zoneArea: [[number, number], [number, number]] | null = null;
  private panelOpen = false;
  /** Once the dispatcher has panned or zoomed, the view is theirs and the map moves no more by itself. */
  private movedByHand = false;

  constructor(
    container: HTMLElement,
    private showBasemap: (status: BasemapStatus) => void,
    onClick: MapClick,
  ) {
    this.map = new MapLibreMap({
      container,
      style: PLAIN_STYLE,
      bounds: CHENNAI,
      fitBoundsOptions: { padding: fitPadding(false) },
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
    this.boards = new ZoneBoards(this.map.getCanvasContainer(), container, (lng, lat) => this.map.project([lng, lat]));
    this.map.on("move", () => this.boards.place());
    this.map.on("movestart", (event) => {
      // Only a move that a person made carries the browser event that caused it.
      if ((event as { originalEvent?: Event }).originalEvent) this.movedByHand = true;
    });
    this.map.on("click", ({ point, lngLat, originalEvent }) => {
      // A board covers whatever is under it, so a press on it means the zone.
      const zoneId = boardZoneId(originalEvent.target);
      const incidentId = boardIncidentId(originalEvent.target);
      const driverId = zoneId || incidentId ? null : this.driverAt(point);
      onClick({ lat: lngLat.lat, lng: lngLat.lng }, driverId, zoneId, incidentId);
    });
    // Fires for the plain style and again for the street map style, which starts without our layers.
    this.map.on("style.load", () => this.addOverlay());
    this.tileRetry = new TileRetry(({ sourceId, canonical }) => {
      if (this.map.getSource(sourceId)) this.map.refreshTiles(sourceId, [canonical]);
    }, this.onBasemap);
    this.watchTiles();
    window.addEventListener("online", this.loadMissingBasemap);
    void this.loadBasemap();
  }

  private onBasemap = (status: BasemapStatus): void => {
    this.basemapFailed = status === "failed";
    this.showBasemap(status);
  };

  private loadMissingBasemap = (): void => {
    if (this.basemapFailed) void this.loadBasemap();
  };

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
    this.source(ZONES)?.setData(borderLines(zones)).catch(ignoreRemovedSource);
    this.boards.setZones(zones);
    this.fitFirstZones(zones);
  }

  /** The right panel opened or closed, so the free part of the map changed. */
  setPanelOpen(open: boolean): void {
    if (open === this.panelOpen) return;
    this.panelOpen = open;
    this.boards.setCovered(coveredEdges(open));
    this.fitZones(moveMs(prefersReducedMotion()));
  }

  setPins(pins: Pin[]): void {
    this.pins.forEach((pin) => pin.remove());
    this.pins = pins.map(({ at, label }) =>
      new Marker({ element: createPin(label), anchor: "bottom", offset: [0, 4] }).setLngLat(at).addTo(this.map),
    );
  }

  setIncidents(incidents: Incident[]): void {
    this.incidents.forEach((marker) => marker.remove());
    // Newest added last, so it is on top where two share a place.
    this.incidents = [...incidents].reverse().map((incident) =>
      new Marker({ element: createIncidentBoard(incident), anchor: "bottom-left", offset: INCIDENT_OFFSET_PX })
        .setLngLat(incident.loc)
        .addTo(this.map),
    );
  }

  setDriverLines(lines: MapLines): void {
    this.lines = lines;
    this.source(ROUTE)?.setData(lineData(lines.route)).catch(ignoreRemovedSource);
    this.source(TRAIL)?.setData(lineData(lines.trail)).catch(ignoreRemovedSource);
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
    window.removeEventListener("online", this.loadMissingBasemap);
    const request = this.basemapRequest;
    this.basemapRequest = null;
    request?.abort();
    this.tileRetry.forget();
    this.boards.remove();
    this.map.remove();
  }

  /** The first zones decide the view. Later loads leave it as it is. */
  private fitFirstZones({ features }: ZoneCollection): void {
    const all = features.flatMap((zone) => boundsOf(zone) ?? []);
    if (this.zoneArea || all.length === 0) return;
    this.zoneArea = [
      [Math.min(...all.map((b) => b.west)), Math.min(...all.map((b) => b.south))],
      [Math.max(...all.map((b) => b.east)), Math.max(...all.map((b) => b.north))],
    ];
    this.fitZones(0);
  }

  private fitZones(duration: number): void {
    if (!this.zoneArea || this.movedByHand) return;
    this.map.fitBounds(this.zoneArea, { padding: fitPadding(this.panelOpen), linear: true, duration });
  }

  private driverAt({ x, y }: { x: number; y: number }): string | null {
    if (!this.map.getLayer(DRIVER_LAYER)) return null;
    const hits = this.map.queryRenderedFeatures(
      [
        [x - HIT_PX, y - HIT_PX],
        [x + HIT_PX, y + HIT_PX],
      ],
      { layers: [DRIVER_LAYER] },
    );
    const places = hits.map(({ geometry, properties }) => ({
      id: String(properties.id),
      ...this.map.project((geometry as Point).coordinates as [number, number]),
    }));
    return nearestTo({ x, y }, places)?.id ?? null;
  }

  private source(id: string): GeoJSONSource | undefined {
    return this.map.getSource<GeoJSONSource>(id);
  }

  private watchTiles(): void {
    this.map.on("error", (event) => {
      if (!isStreetMapEvent(event)) return console.error(event.error);
      const tile = tileOf(event);
      if (tile) this.tileRetry.tileFailed(tile);
      else this.tileRetry.sourceFailed();
    });
    this.map.on("sourcedata", (event) => {
      const tile = isStreetMapEvent(event) && tileOf(event);
      if (tile) this.tileRetry.tileLoaded(tile);
    });
  }

  /** Under the markers: the trail first, then the route with its white edge. */
  private addDriverLines(): void {
    this.map.addSource(TRAIL, { type: "geojson", data: lineData(this.lines.trail) });
    this.map.addSource(ROUTE, { type: "geojson", data: lineData(this.lines.route) });
    this.map.addLayer({
      id: TRAIL,
      type: "line",
      source: TRAIL,
      paint: { "line-color": PALETTE.slate, "line-width": 3, "line-dasharray": [2, 2] },
    });
    const round = { "line-cap": "round", "line-join": "round" } as const;
    this.map.addLayer({
      id: `${ROUTE}-edge`,
      type: "line",
      source: ROUTE,
      layout: round,
      paint: { "line-color": PALETTE.white, "line-width": 9 },
    });
    this.map.addLayer({
      id: ROUTE,
      type: "line",
      source: ROUTE,
      layout: round,
      paint: { "line-color": PALETTE.busy, "line-width": 5 },
    });
  }

  private addOverlay(): void {
    this.driversBusy = false; // an update the old style was preparing is gone with it
    this.map.addSource(ZONES, { type: "geojson", data: borderLines(this.zones) });
    this.map.addSource(DRIVERS, { type: "geojson", data: this.drivers });
    // Quiet on purpose, and under the water of the street map, so a line ends where the sea begins.
    const water = this.map.getLayer(WATER_LAYER) ? WATER_LAYER : undefined;
    this.map.addLayer(
      {
        id: "fleet-zone-line",
        type: "line",
        source: ZONES,
        paint: { "line-color": PALETTE["zone-line"], "line-width": 1 },
      },
      water,
    );
    this.addDriverLines();
    for (const name of DRAW_ORDER) {
      this.map.addImage(name, drawMarker(MARKERS[name]), { pixelRatio: MARKER_PIXEL_RATIO });
    }
    this.map.addImage(RING, drawMarker(SELECTED_RING), { pixelRatio: MARKER_PIXEL_RATIO });
    this.map.addLayer({
      id: "fleet-driver-ring",
      type: "symbol",
      source: DRIVERS,
      filter: ["==", ["get", "selected"], true],
      layout: { "icon-image": RING, "icon-allow-overlap": true, "icon-ignore-placement": true },
    });
    this.map.addLayer({
      id: DRIVER_LAYER,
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

function lineData(line: LineString | null | undefined) {
  return {
    type: "FeatureCollection" as const,
    features: line ? [{ type: "Feature" as const, geometry: line, properties: {} }] : [],
  };
}

function createPin(label: string): HTMLElement {
  const pin = document.createElement("div");
  pin.className = "pin";
  const name = document.createElement("span");
  name.className = "board";
  name.textContent = label;
  pin.append(name, document.createElement("i"));
  return pin;
}

function createIncidentBoard({ id, type }: Incident): HTMLElement {
  const board = document.createElement("div");
  board.className = "incident-board";
  board.dataset.incident = id;
  board.title = `${id}, ${INCIDENT_WORDS[type] ?? type}`;
  board.textContent = "!";
  return board;
}

/** The ID of the incident whose board was pressed, or null. */
function boardIncidentId(target: EventTarget | null): string | null {
  return (target instanceof Element && target.closest<HTMLElement>(".incident-board")?.dataset.incident) || null;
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
