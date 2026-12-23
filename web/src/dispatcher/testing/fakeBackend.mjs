/**
 * A small stand-in for the backend, for working on the dispatcher page alone. Follows CONTRACTS.md §2, §4.2 and §5.
 * An assigned order is accepted, picked up and delivered by itself, a few seconds apart.
 *
 *   node src/dispatcher/testing/fakeBackend.mjs [port] [drivers] [speed]     (default 8181 50 10)
 *   BACKEND_URL=http://localhost:8181 npx vite --port 5181
 *
 * Test switches, all POST:
 *   /test/sim-stop   the simulator stops: only pings are sent     /test/sim-start   it runs again
 *   /test/pause      clock pauses, no GPS                         /test/resume      it goes on
 *   /test/mute       nothing at all is sent (a half-open socket)  /test/unmute
 *   /test/reset      new hello + snapshot on the same socket, with a LOWER last_event_id
 *   /test/orders     40 orders in all three groups        /test/no-orders  none
 *   /test/taken      the next assignment is refused: another dispatcher was first
 *   /test/lines-fail route and trail answer 503          /test/lines-ok   they work again
 */
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const [port = 8181, driverCount = 50, speed = 10] = process.argv.slice(2).map(Number);
const SIM_START = Date.parse("2026-12-23T09:00:00+05:30");
const ZONES = [
  { id: "Z-NORTH", name: "North Zone", south: 13.08, north: 13.155, west: 80.185, east: 80.305 },
  { id: "Z-CENTRAL", name: "Central Zone", south: 13.03, north: 13.08, west: 80.185, east: 80.305 },
  { id: "Z-SOUTH", name: "South Zone", south: 12.97, north: 13.03, west: 80.185, east: 80.305 },
  { id: "Z-OMR", name: "OMR Zone", south: 12.895, north: 12.97, west: 80.185, east: 80.305 },
];
const PLACES = ["Anna Salai", "Velachery Main Road", "Poonamallee High Road", "OMR", "Sardar Patel Road", "GST Road"];
const STEP_MS = 4000;
const STATUSES = ["free", "free", "busy", "busy", "busy"];

const sockets = new Set();
const pending = new Map();
let drivers = [];
let simMs = SIM_START;
let lastEventId = 100;
let simRunning = true;
let paused = false;
let muted = false;
let orders = [];
let orderNo = 0;
let taken = false;
let linesFail = false;
/** Recent points per driver, [lng, lat]. At 10x, 180 real seconds are 30 simulated minutes. */
const trails = new Map();
const TRAIL_POINTS = 180;

const zoneCollection = {
  type: "FeatureCollection",
  features: ZONES.map(({ id, name, south, north, west, east }) => ({
    type: "Feature",
    properties: { id, name },
    geometry: {
      type: "Polygon",
      coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
    },
  })),
};

const simNow = () => new Date(simMs).toISOString();
const clock = () => ({ sim_now: simNow(), speed, paused });
const send = (socket, message) => !muted && socket.send(JSON.stringify(message));
const broadcast = (message) => sockets.forEach((socket) => send(socket, message));

function placeDrivers() {
  drivers = Array.from({ length: driverCount }, (_, i) => {
    const zone = ZONES[i % ZONES.length];
    const angle = Math.random() * 2 * Math.PI;
    return {
      zone,
      id: `D${String(i + 1).padStart(4, "0")}`,
      // Exactly one driver is "offered", so a test can follow that one diamond.
      status: i === 0 ? "offered" : STATUSES[i % STATUSES.length],
      lat: zone.south + Math.random() * (zone.north - zone.south),
      lng: zone.west + Math.random() * (zone.east - zone.west),
      north: Math.sin(angle),
      east: Math.cos(angle),
      seenAt: Date.now(),
    };
  });
}

/** One real second of driving at 10 m/s, turning back at the edge of the zone. */
function drive(driver) {
  const step = (10 * speed) / 111_320;
  if (driver.lat + driver.north * step > driver.zone.north || driver.lat + driver.north * step < driver.zone.south) {
    driver.north *= -1;
  }
  if (driver.lng + driver.east * step > driver.zone.east || driver.lng + driver.east * step < driver.zone.west) {
    driver.east *= -1;
  }
  driver.lat += driver.north * step;
  driver.lng += driver.east * step;
}

function sendPoint(driver) {
  driver.seenAt = Date.now();
  const trail = [...(trails.get(driver.id) ?? []), [driver.lng, driver.lat]];
  trails.set(driver.id, trail.slice(-TRAIL_POINTS));
  pending.set(driver.id, {
    id: driver.id,
    lat: driver.lat,
    lng: driver.lng,
    sim_ts: simNow(),
    sent_at: Date.now(),
    backlog: false,
  });
}

const zoneIdAt = ({ lat, lng }) =>
  ZONES.find((zone) => lat >= zone.south && lat <= zone.north && lng >= zone.west && lng <= zone.east)?.id ?? null;

const lineOf = (coordinates) => (coordinates.length < 2 ? null : { type: "LineString", coordinates });

/** The way ahead of a driver with a job: a bent line in the direction of travel. A free driver has none. */
function routeOf({ status, lat, lng, north, east }) {
  if (status === "free") return null;
  const [up, right] = [Math.sign(north) * 0.006, Math.sign(east) * 0.006];
  return lineOf([[lng, lat], [lng + right, lat], [lng + right, lat + up], [lng + 2 * right, lat + up]]);
}

/** GET /api/drivers/{id}/route and /trail. Returns [HTTP status, body]. */
function driverLine(id, kind) {
  if (linesFail) return [503, { error: { code: "db_down", message: "Database is down." } }];
  const driver = drivers.find((candidate) => candidate.id === id);
  if (!driver) return [404, { error: { code: "driver_not_found", message: `No driver ${id}.` } }];
  if (kind === "route") return [200, { driver_id: id, line: routeOf(driver) }];
  const line = lineOf(trails.get(id) ?? []);
  return [200, { driver_id: id, from_sim: minutes(-30), to_sim: simNow(), line }];
}

const point = () => ({ lat: 12.92 + Math.random() * 0.2, lng: 80.2 + Math.random() * 0.08 });
const minutes = (count) => new Date(simMs + count * 60_000).toISOString();

function newOrder({ pickup = point(), dropoff = point(), deadline = minutes(45) } = {}) {
  orderNo += 1;
  const order = {
    id: `O${String(orderNo).padStart(5, "0")}`,
    status: "created",
    pickup,
    dropoff,
    pickup_label: PLACES[orderNo % PLACES.length],
    dropoff_label: PLACES[(orderNo + 1) % PLACES.length],
    zone_id: zoneIdAt(dropoff),
    created_sim: simNow(),
    deadline,
    driver_id: null,
    eta: null,
    delay_min: 0,
    at_risk: false,
    picked_up_sim: null,
    delivered_sim: null,
    distance_m: null,
    offer: null,
  };
  orders.push(order);
  return order;
}

function emit(event_type, payload) {
  lastEventId += 1;
  broadcast({ type: "event", event_id: lastEventId, event_type, sim_ts: simNow(), payload });
}

function change(order, eventType, more) {
  Object.assign(order, more);
  emit(eventType, { ...order });
}

/** 40 orders: a third without a driver, a third late, a third on time. */
function seedOrders() {
  orders = [];
  const busy = drivers.filter((driver) => driver.status === "busy");
  for (let i = 0; i < 40; i += 1) {
    const order = newOrder({ deadline: minutes((i % 3 === 0 ? -4 : 20) + i) });
    if (i % 3 === 0 && i % 2 === 0) order.deadline = minutes(15 + i);
    if (i % 3 !== 0 && busy.length > 0) {
      const eta = i % 3 === 1 ? minutes(25 + i + (i % 7) * 3) : minutes(8 + i / 2);
      Object.assign(order, { status: "assigned", driver_id: busy.pop().id, eta });
    }
  }
}

function deliverLater(order, driver) {
  const steps = [
    ["order.accepted", "busy", { offer: null }],
    ["order.picked_up", "busy", { status: "picked_up", picked_up_sim: simNow() }],
    ["order.delivered", "free", { status: "delivered" }],
  ];
  steps.forEach(([eventType, status, more], index) => {
    setTimeout(() => {
      driver.status = status;
      change(order, eventType, more.status === "delivered" ? { ...more, delivered_sim: simNow() } : more);
    }, STEP_MS * (index + 1));
  });
}

/** Returns [HTTP status, body], like CONTRACTS.md §2. */
function assign(order, { driver_id }) {
  const fail = (code, message) => [409, { error: { code, message } }];
  const driver = drivers.find(({ id }) => id === driver_id);
  if (!driver) return [404, { error: { code: "driver_not_found", message: `No driver ${driver_id}.` } }];
  if (taken) {
    taken = false;
    driver.status = "offered";
    const other = newOrder();
    change(other, "order.assigned", { status: "assigned", driver_id });
  }
  if (driver.status !== "free") return fail("driver_not_free", `Driver ${driver_id} is not free.`);
  if (order.status !== "created") return fail("order_not_open", `Order ${order.id} is not open.`);
  driver.status = "offered";
  const offer = { assignment_id: lastEventId, expires_at: new Date(Date.now() + 30_000).toISOString() };
  change(order, "order.assigned", { status: "assigned", driver_id, offer, eta: minutes(20) });
  deliverLater(order, driver);
  return [200, { order, assignment_id: offer.assignment_id, expires_at: offer.expires_at }];
}

function handleOrders(url, body) {
  if (url === "/api/orders") {
    const order = newOrder(body);
    emit("order.created", { ...order });
    return [201, order];
  }
  const [, id, action] = /^\/api\/orders\/(\w+)\/(assign|cancel)$/.exec(url) ?? [];
  const order = orders.find((candidate) => candidate.id === id);
  if (!order) return [404, { error: { code: "order_not_found", message: `No order ${id}.` } }];
  if (action === "assign") return assign(order, body);
  if (order.status !== "created") return [409, { error: { code: "order_not_open", message: `Order ${id} is not open.` } }];
  change(order, "order.cancelled", { status: "cancelled" });
  return [200, order];
}

const snapshot = () => ({
  type: "snapshot",
  last_event_id: lastEventId,
  orders,
  incidents: [],
  drivers: drivers.map((driver) => ({
    id: driver.id,
    name: `Driver ${driver.id}`,
    status: driver.status,
    controller: "sim",
    online: Date.now() - driver.seenAt <= 10_000,
    loc: { lat: driver.lat, lng: driver.lng },
    sim_ts: simNow(),
    zone_id: driver.zone.id,
    current_order_id: null,
  })),
});

setInterval(() => {
  if (!simRunning) return;
  if (!paused) {
    simMs += 1000 * speed;
    drivers.forEach(drive);
    drivers.filter(() => Math.random() > 0.02).forEach(sendPoint); // 2% of updates are lost
  }
  broadcast({ type: "clock", ...clock() });
}, 1000);

setInterval(() => {
  if (pending.size === 0) return;
  broadcast({ type: "locations", server_sent_at: Date.now(), drivers: [...pending.values()] });
  pending.clear();
}, 250);

setInterval(() => broadcast({ type: "ping" }), 5000);

setInterval(() => emit("driver.control", { driver_id: "D0002", controller: "sim" }), 3000);

const resend = () => broadcast(snapshot());
const switches = {
  "/test/orders": () => (seedOrders(), resend()),
  "/test/no-orders": () => ((orders = []), resend()),
  "/test/taken": () => (taken = true),
  "/test/lines-fail": () => (linesFail = true),
  "/test/lines-ok": () => (linesFail = false),
  "/test/sim-stop": () => (simRunning = false),
  "/test/sim-start": () => (simRunning = true),
  "/test/pause": () => (paused = true),
  "/test/resume": () => (paused = false),
  "/test/mute": () => (muted = true),
  "/test/unmute": () => (muted = false),
  "/test/reset": () => {
    lastEventId = 1;
    simMs = SIM_START;
    pending.clear();
    trails.clear();
    placeDrivers();
    orders = [];
    orderNo = 0;
    broadcast({ type: "hello", ...clock() });
    broadcast(snapshot());
  },
};

const server = createServer((request, response) => {
  const reply = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.url === "/api/zones") return reply(200, zoneCollection);
  const line = /^\/api\/drivers\/(\w+)\/(route|trail)(\?.*)?$/.exec(request.url);
  if (line) return reply(...driverLine(line[1], line[2]));
  if (request.method === "POST" && switches[request.url]) {
    switches[request.url]();
    return reply(200, { ok: true });
  }
  if (request.method === "POST" && request.url.startsWith("/api/orders")) {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => reply(...handleOrders(request.url, text ? JSON.parse(text) : {})));
    return;
  }
  return reply(404, { error: { code: "not_found", message: "Not in the fake backend." } });
});

new WebSocketServer({ server, path: "/ws/dispatch" }).on("connection", (socket, request) => {
  console.log(`connected ${request.url}`);
  send(socket, { type: "hello", ...clock() });
  send(socket, snapshot());
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});

placeDrivers();
server.listen(port, () => console.log(`fake backend on ${port}: ${driverCount} drivers at ${speed}x`));
