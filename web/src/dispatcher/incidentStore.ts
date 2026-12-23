import type { Incident } from "../contract";

const newestFirst = (a: Incident, b: Incident) => b.sim_ts.localeCompare(a.sim_ts) || b.id.localeCompare(a.id);

/**
 * Incidents from the snapshot and `incident.created`. The arrays keep their identity until something changes,
 * so the map and the lists do no work twice a second.
 */
export class IncidentStore {
  private byId = new Map<string, Incident>();
  /** Arrived while the page was open and not looked at yet. */
  private fresh = new Set<string>();
  private list: Incident[] = [];
  private newList: Incident[] = [];
  private causes: ReadonlyMap<string, string> = new Map();

  replace(incidents: Incident[]): void {
    this.byId = new Map(incidents.filter(isIncident).map((incident) => [incident.id, incident]));
    this.fresh = new Set([...this.fresh].filter((id) => this.byId.has(id)));
    this.rebuild();
  }

  add(incident: Incident): void {
    if (!isIncident(incident) || this.byId.has(incident.id)) return;
    this.byId.set(incident.id, incident);
    this.fresh.add(incident.id);
    this.rebuild();
  }

  /** Without an ID: all of them. */
  see(id?: string): void {
    const before = this.fresh.size;
    if (id === undefined) this.fresh.clear();
    else this.fresh.delete(id);
    if (this.fresh.size !== before) this.rebuild();
  }

  all(): Incident[] {
    return this.list;
  }

  unseen(): Incident[] {
    return this.newList;
  }

  /** Order ID to the newest incident that delayed it. */
  delayedBy(): ReadonlyMap<string, string> {
    return this.causes;
  }

  private rebuild(): void {
    this.list = [...this.byId.values()].sort(newestFirst);
    this.newList = this.list.filter(({ id }) => this.fresh.has(id));
    const oldestFirst = [...this.list].reverse();
    this.causes = new Map(oldestFirst.flatMap(({ id, affected_order_ids }) => affected_order_ids.map((order) => [order, id])));
  }
}

function isIncident(value: Incident): boolean {
  return (
    typeof value?.id === "string" && typeof value.sim_ts === "string" && Array.isArray(value.affected_order_ids) &&
    typeof value.loc?.lat === "number" && typeof value.loc.lng === "number"
  );
}

export const INCIDENT_WORDS: Record<Incident["type"], string> = {
  traffic: "Traffic",
  accident: "Accident",
  road_closed: "Road closed",
  vehicle_issue: "Vehicle problem",
  weather: "Weather",
  customer: "Customer",
  other: "Other problem",
};
