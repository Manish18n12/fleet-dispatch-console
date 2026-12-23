import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ZoneCollection } from "../contract";
import { FleetMap } from "./fleetMap";
import { fitPadding } from "./mapFrame";

/** Only what the camera needs: it keeps the listeners and writes down every move. */
const gl = vi.hoisted(() => ({
  fitBounds: vi.fn(),
  listeners: new Map<string, (event: object) => void>(),
}));

vi.mock("maplibre-gl", () => {
  const Control = class {};
  return {
    Map: class {
      touchZoomRotate = { disableRotation: () => {} };
      fitBounds = gl.fitBounds;
      addControl() {}
      getCanvasContainer = () => document.createElement("div");
      on(type: string, listener: (event: object) => void) {
        gl.listeners.set(type, listener);
      }
      getSource() {}
      project = () => ({ x: 0, y: 0 });
      remove() {}
    },
    AttributionControl: Control,
    NavigationControl: Control,
    ScaleControl: Control,
    Marker: Control,
    setWorkerUrl: () => {},
  };
});

const ZONES: ZoneCollection = {
  type: "FeatureCollection",
  features: [{
    type: "Feature", properties: { id: "Z-SOUTH", name: "South Zone" },
    geometry: { type: "Polygon", coordinates: [[[80.2, 12.9], [80.3, 12.9], [80.3, 13.1], [80.2, 12.9]]] },
  }],
};
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  gl.fitBounds.mockReset();
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
});
afterEach(() => vi.unstubAllGlobals());

const createMap = () => new FleetMap(document.createElement("div"), () => {}, () => {});
const moves = () => gl.fitBounds.mock.calls.map(([, options]) => options);

it("fits the zones into the free part once, and again when the right panel opens or closes", () => {
  const map = createMap();
  map.setZones(ZONES);
  map.setZones(ZONES);
  map.setPanelOpen(true);
  map.setPanelOpen(true);
  map.setPanelOpen(false);
  expect(moves()).toEqual([
    { padding: fitPadding(false), linear: true, duration: 0 },
    { padding: fitPadding(true), linear: true, duration: 200 },
    { padding: fitPadding(false), linear: true, duration: 200 },
  ]);
});

it("moves at once with reduced motion", () => {
  reducedMotion = true;
  const map = createMap();
  map.setZones(ZONES);
  map.setPanelOpen(true);
  expect(moves().map(({ duration }) => duration)).toEqual([0, 0]);
});

it("makes room for a panel that was open before the zones arrived", () => {
  const map = createMap();
  map.setPanelOpen(true);
  expect(moves()).toEqual([]);
  map.setZones(ZONES);
  expect(moves()).toEqual([{ padding: fitPadding(true), linear: true, duration: 0 }]);
});

it("leaves the view alone after the dispatcher has moved it, but not after its own moves", () => {
  const map = createMap();
  map.setZones(ZONES);
  gl.listeners.get("movestart")!({}); // the map's own move carries no browser event
  map.setPanelOpen(true);
  expect(moves()).toHaveLength(2);
  gl.listeners.get("movestart")!({ originalEvent: new MouseEvent("mousedown") });
  map.setPanelOpen(false);
  expect(moves()).toHaveLength(2);
});

it("loads a street map that failed again when the network is back, and leaves a good one alone", async () => {
  const load = vi.fn(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", load);
  const map = createMap();
  window.dispatchEvent(new Event("online")); // still loading
  expect(load).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => {
    window.dispatchEvent(new Event("online"));
    expect(load).toHaveBeenCalledTimes(2);
  });
  map.destroy();
  window.dispatchEvent(new Event("online"));
  expect(load).toHaveBeenCalledTimes(2);
});
