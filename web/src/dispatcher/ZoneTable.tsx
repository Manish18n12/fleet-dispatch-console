import type { ReactNode } from "react";
import Notice from "../Notice";
import { Shape } from "../Shape";
import { MARKERS } from "../shapes";
import type { DriverActivity } from "./fleet";
import type { ZonesState } from "./useZones";
import type { ActivityCounts, ZoneCounts } from "./zoneCounts";

const COLUMNS: { activity: DriverActivity; label: string }[] = [
  { activity: "free", label: "Free" },
  { activity: "offered", label: "Offered" },
  { activity: "busy", label: "Busy" },
  { activity: "offline", label: "Offline" },
];

interface Props {
  zones: ZonesState;
  retry: () => void;
  /** Null until the zones are loaded. */
  zoneCounts: ZoneCounts | null;
  allDrivers: ActivityCounts;
  /** No snapshot yet, so no number is known. */
  unknown: boolean;
  openZoneId: string | null;
  onOpen: (zoneId: string) => void;
}

/** Drivers by zone and state. Its heads are also the key to the map. */
export default function ZoneTable({ zones, retry, zoneCounts, allDrivers, unknown, openZoneId, onOpen }: Props) {
  const noZone = zoneCounts && zoneCounts.zones.length > 0 && hasDrivers(zoneCounts.noZone) ? zoneCounts.noZone : null;
  return (
    <section className="zones" aria-labelledby="zone-table-title">
      <h2 id="zone-table-title">Drivers by zone</h2>
      <table aria-labelledby="zone-table-title">
        <thead>
          <tr>
            <td />
            {COLUMNS.map(({ activity, label }) => (
              <th key={activity} scope="col">
                <Shape parts={MARKERS[activity]} size={18} />
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {zoneCounts?.zones.map(({ id, name, counts }) => (
            <Row
              key={id}
              name={
                <button type="button" className="zone-open" aria-current={id === openZoneId || undefined} onClick={() => onOpen(id)}>
                  {name}
                </button>
              }
              counts={counts}
              unknown={unknown}
            />
          ))}
          {noZone && <Row name="No zone" counts={noZone} unknown={unknown} />}
        </tbody>
        <tfoot>
          <Row name="All drivers" counts={allDrivers} unknown={unknown} />
        </tfoot>
      </table>
      <ZonesMessage zones={zones} retry={retry} />
      <p className="hint">Offline means no GPS for 10 seconds.</p>
    </section>
  );
}

function Row({ name, counts, unknown }: { name: ReactNode; counts: ActivityCounts; unknown: boolean }) {
  return (
    <tr>
      <th scope="row">{name}</th>
      {COLUMNS.map(({ activity }) => (
        <td key={activity} className={!unknown && counts[activity] === 0 ? "zero" : undefined}>
          {unknown ? "–" : counts[activity]}
        </td>
      ))}
    </tr>
  );
}

function ZonesMessage({ zones, retry }: { zones: ZonesState; retry: () => void }) {
  if (zones.state === "loading") return <p className="hint">Loading zones…</p>;
  if (zones.state === "error") {
    return (
      <Notice kind="error" role="alert" action={{ label: "Try again", onPress: retry }}>
        Zones could not be loaded. {zones.message}
      </Notice>
    );
  }
  return zones.zones.features.length === 0 ? <p className="hint">No zones are set up in the database.</p> : null;
}

function hasDrivers(counts: ActivityCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}
