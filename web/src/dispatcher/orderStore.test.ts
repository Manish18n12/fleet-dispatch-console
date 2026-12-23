import { expect, it } from "vitest";
import { OrderStore } from "./orderStore";
import { order } from "./testing/orders";

it("replaces everything with a snapshot and takes the full order from each event", () => {
  const store = new OrderStore();
  store.replace([order({ id: "O00001" }), order({ id: "O00002" })]);
  const assigned = order({ id: "O00002", status: "assigned", driver_id: "D0001" });
  expect(store.apply("order.assigned", assigned)).toEqual({ id: "D0001", status: "offered" });
  expect(store.apply("order.assigned", assigned)).toEqual({ id: "D0001", status: "offered" });
  expect(store.all()).toEqual([order({ id: "O00001" }), assigned]);
  store.replace([]);
  expect(store.all()).toEqual([]);
});

it("changes no driver for a new, cancelled or unknown event", () => {
  const store = new OrderStore();
  expect(store.apply("order.created", order())).toBeNull();
  expect(store.apply("order.cancelled", order({ status: "cancelled" }))).toBeNull();
  expect(store.apply("something.new", order({ id: "O00009" }))).toBeNull();
  expect(store.apply("order.created", {})).toBeNull();
  expect(store.all().map(({ status }) => status)).toEqual(["cancelled"]);
});

it("never lets the answer to create overwrite what an event already said", () => {
  const store = new OrderStore();
  store.apply("order.cancelled", order({ status: "cancelled" }));
  store.addIfMissing(order());
  expect(store.all()[0].status).toBe("cancelled");
});
