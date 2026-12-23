import type { Order } from "../../contract";

/** An order as the server sends it, for tests. */
export const order = (more: Partial<Order> = {}): Order => ({
  id: "O00001",
  status: "created",
  pickup: { lat: 13.02, lng: 80.23 },
  dropoff: { lat: 13.05, lng: 80.25 },
  pickup_label: "Anna Salai",
  dropoff_label: "Velachery Main Road",
  zone_id: "Z-CENTRAL",
  created_sim: "2026-12-23T09:00:00+05:30",
  deadline: "2026-12-23T09:45:00+05:30",
  driver_id: null,
  eta: null,
  delay_min: 0,
  at_risk: false,
  picked_up_sim: null,
  delivered_sim: null,
  distance_m: null,
  offer: null,
  ...more,
});
