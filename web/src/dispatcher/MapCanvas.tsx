import { useEffect, useRef, useState } from "react";
import type { Incident, ZoneCollection } from "../contract";
import Notice from "../Notice";
import { prefersReducedMotion } from "../reducedMotion";
import type { Fleet } from "./fleet";
import { FleetMap, type BasemapStatus, type MapClick, type MapLines, type Pin } from "./fleetMap";
import type { FreeByZone } from "./zoneBoards";

/** 30 frames a second looks smooth at city zoom and costs half of 60. */
const FRAME_MS = 33;
/** With nothing moving, redraw this often so a driver going offline still changes its marker. */
const IDLE_FRAME_MS = 500;

interface Props {
  fleet: Fleet;
  zones: ZoneCollection | null;
  freeByZone: FreeByZone;
  pins: Pin[];
  incidents: Incident[];
  selectedDriverId: string | null;
  /** The right panel is open, so less of the map is free. */
  panelOpen: boolean;
  lines: MapLines;
  onClick: MapClick;
}

export default function MapCanvas({ fleet, zones, freeByZone, pins, incidents, selectedDriverId, panelOpen, lines, onClick }: Props) {
  const container = useRef<HTMLDivElement>(null);
  // The map is made once, so it calls whatever handler is current.
  const click = useRef(onClick);
  click.current = onClick;
  const [map, setMap] = useState<FleetMap | null>(null);
  const [basemap, setBasemap] = useState<BasemapStatus>("loading");
  const [mapError, setMapError] = useState(false);

  useEffect(() => {
    let created: FleetMap;
    try {
      created = new FleetMap(container.current!, setBasemap, (...hit) => click.current(...hit));
    } catch (error) {
      console.error(error);
      setMapError(true);
      return;
    }
    setMap(created);
    return () => {
      setMap(null);
      created.destroy();
    };
  }, []);

  // Before the zones, so the first view already leaves room for an open panel.
  useEffect(() => {
    map?.setPanelOpen(panelOpen);
  }, [map, panelOpen]);

  useEffect(() => {
    if (map && zones) map.setZones(zones);
  }, [map, zones]);

  useEffect(() => {
    map?.setFreeByZone(freeByZone);
  }, [map, freeByZone]);

  useEffect(() => {
    map?.setPins(pins);
  }, [map, pins]);

  useEffect(() => {
    map?.setIncidents(incidents);
  }, [map, incidents]);

  useEffect(() => {
    map?.setDriverLines(lines);
  }, [map, lines]);

  useEffect(() => {
    if (!map) return;
    let lastDrawMs = 0;
    const draw = () => {
      const now = Date.now();
      if (now - lastDrawMs >= (fleet.anyMoving(now) ? FRAME_MS : IDLE_FRAME_MS)) {
        map.setDrivers(fleet.features(now, prefersReducedMotion(), selectedDriverId));
        lastDrawMs = now;
      }
      frame = requestAnimationFrame(draw);
    };
    let frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [map, fleet, selectedDriverId]);

  return (
    <>
      <div ref={container} className="map-canvas" />
      {mapError && (
        <div className="map-message" role="alert">
          <strong>The map cannot be drawn</strong>
          <p>The usual cause is WebGL being off. Turn on hardware acceleration in the browser, then reload.</p>
        </div>
      )}
      {basemap === "failed" && (
        <div className="notice-bottom">
          <Notice
            kind="error"
            role="status"
            action={{ label: "Load street map", onPress: () => void map?.loadBasemap() }}
          >
            The street map did not load. Zones and drivers are not affected.
          </Notice>
        </div>
      )}
    </>
  );
}
