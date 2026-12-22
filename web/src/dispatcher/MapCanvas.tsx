import { memo, useEffect, useRef, useState } from "react";
import type { ZoneCollection } from "../contract";
import type { Fleet } from "./fleet";
import { FleetMap, type BasemapStatus } from "./fleetMap";

/** 30 frames a second looks smooth at city zoom and costs half of 60. */
const FRAME_MS = 33;
/** With nothing moving, redraw this often so a driver going offline still fades. */
const IDLE_FRAME_MS = 500;

interface Props {
  fleet: Fleet;
  zones: ZoneCollection | null;
}

function MapCanvas({ fleet, zones }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<FleetMap | null>(null);
  const [basemap, setBasemap] = useState<BasemapStatus>("loading");
  const [mapError, setMapError] = useState(false);

  useEffect(() => {
    let created: FleetMap;
    try {
      created = new FleetMap(container.current!, setBasemap);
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

  useEffect(() => {
    if (map && zones) map.setZones(zones);
  }, [map, zones]);

  useEffect(() => {
    if (!map) return;
    let lastDrawMs = 0;
    const draw = () => {
      const now = Date.now();
      if (now - lastDrawMs >= (fleet.anyMoving(now) ? FRAME_MS : IDLE_FRAME_MS)) {
        map.setDrivers(fleet.features(now));
        lastDrawMs = now;
      }
      frame = requestAnimationFrame(draw);
    };
    let frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [map, fleet]);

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
        <div className="notice notice-bottom" role="status">
          <span>The street map did not load. Zones and drivers are not affected.</span>
          <button type="button" onClick={() => void map?.loadBasemap()}>
            Load street map
          </button>
        </div>
      )}
    </>
  );
}

export default memo(MapCanvas);
