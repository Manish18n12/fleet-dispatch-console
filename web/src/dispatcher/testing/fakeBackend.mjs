/**
 * A small stand-in for the backend, for working on the dispatcher page alone. Follows CONTRACTS.md §4.2.
 *
 *   node src/dispatcher/testing/fakeBackend.mjs [port] [drivers] [speed]     (default 8181 50 10)
 *   BACKEND_URL=http://localhost:8181 npx vite --port 5181
 *
 * Test switches, all POST:
 *   /test/sim-stop   the simulator stops: only pings are sent     /test/sim-start   it runs again
 *   /test/pause      clock pauses, no GPS                         /test/resume      it goes on
 *   /test/mute       nothing at all is sent (a half-open socket)  /test/unmute
 *   /test/reset      new hello + snapshot on the same socket, with a LOWER last_event_id
 */
import { createServer } from "node:http";
import { WebSocketServer } from "ws";

const [port = 8181, driverCount = 50, speed = 10] = process.argv.slice(2).map(Number);
const SIM_START = Date.parse("2026-12-23T09:00:00+05:30");
const ZONES = [
  { id: "Z-NORTH", name: "North Zone", south: 13.08, north: 13.15, west: 80.22, east: 80.3 },
  { id: "Z-CENTRAL", name: "Central Zone", south: 13.03, north: 13.08, west: 80.2, east: 80.29 },
  { id: "Z-SOUTH", name: "South Zone", south: 12.97, north: 13.03, west: 80.19, east: 80.27 },
  { id: "Z-OMR", name: "OMR Zone", south: 12.9, north: 12.97, west: 80.22, east: 80.26 },
];
const STATUSES = ["free", "free", "busy", "busy", "busy"];

const sockets = new Set();
const pending = new Map();
let drivers = [];
let simMs = SIM_START;
let lastEventId = 100;
let simRunning = true;
let paused = false;
let muted = false;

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
      // Exactly one driver is "offered", so a test can follow that one orange dot.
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
  pending.set(driver.id, {
    id: driver.id,
    lat: driver.lat,
    lng: driver.lng,
    sim_ts: simNow(),
    sent_at: Date.now(),
    backlog: false,
    status: driver.status,
    controller: "sim",
  });
}

const snapshot = () => ({
  type: "snapshot",
  last_event_id: lastEventId,
  orders: [],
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

setInterval(() => {
  lastEventId += 1;
  const payload = { driver_id: "D0002", controller: "sim" };
  broadcast({ type: "event", event_id: lastEventId, event_type: "driver.control", sim_ts: simNow(), payload });
}, 3000);

const switches = {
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
    placeDrivers();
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
  if (request.method === "POST" && switches[request.url]) {
    switches[request.url]();
    return reply(200, { ok: true });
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
