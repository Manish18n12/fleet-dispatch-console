/**
 * Loses the network for real, in a real browser, and checks that nothing is lost and nothing happens twice.
 * The stack must be running. From /web:  npm run check:offline
 *
 * The pages connect through a small proxy in this script. Cutting it ends every open connection and refuses
 * new ones, like a dead phone signal. The browser's offline mode is switched on too, but on its own it may leave
 * an open WebSocket alone.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PICTURES = resolve(REPO, "docs/screenshots/offline");
const RESULT = resolve(REPO, "docs/results/offline.json");
const API = "http://localhost:8000/api";
const DRIVER = process.argv[2] ?? "D0011";
const NOTE = "Heavy traffic near the flyover, I will be 15 minutes late";

let failures = 0;
const checks = [];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function check(name, passed, detail = "") {
  if (!passed) failures += 1;
  checks.push({ name, passed, detail: String(detail) });
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
}

/** A signal that can be switched off. */
async function startProxy() {
  const open = new Set();
  let connected = true;
  const server = net.createServer((phone) => {
    if (!connected) return phone.destroy();
    const web = net.connect(5173, "127.0.0.1");
    for (const [from, to] of [[phone, web], [web, phone]]) {
      open.add(from);
      from.pipe(to);
      from.on("error", () => to.destroy());
      from.on("close", () => (open.delete(from), to.destroy()));
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://localhost:${server.address().port}`,
    async cut(page) {
      connected = false;
      await page.context().setOffline(true);
      open.forEach((socket) => socket.destroy());
    },
    async restore(page) {
      connected = true;
      await page.context().setOffline(false);
    },
    stop: () => (open.forEach((socket) => socket.destroy()), server.close()),
  };
}

async function api(path, body) {
  const options = body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(API + path, options);
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** Reads the real database, not the API. */
function sql(query) {
  const command = `psql -U $POSTGRES_USER -d $POSTGRES_DB -At -c "SELECT COALESCE(json_agg(t), '[]') FROM (${query}) t"`;
  return JSON.parse(execFileSync("docker", ["compose", "exec", "-T", "db", "sh", "-c", command], { cwd: REPO, encoding: "utf8" }));
}

async function until(what, condition, limitMs = 60_000) {
  const end = Date.now() + limitMs;
  for (; Date.now() < end; await wait(200)) if (await condition()) return;
  throw new Error(`Waited too long for: ${what}`);
}

async function createOrder(near) {
  const deadline = new Date(Date.parse((await (await fetch("http://localhost:8000/health")).json()).sim_now) + 90 * 60_000);
  const place = (lat, lng) => ({ lat: near.lat + lat, lng: near.lng + lng });
  return api("/orders", { pickup: place(0.008, 0.003), dropoff: place(0.003, 0.009), deadline: deadline.toISOString() });
}

/** Everything one page sent and received on its live connection. */
function record(page) {
  const log = { sent: [], received: [], sockets: [] };
  page.on("websocket", (socket) => {
    log.sockets.push(socket.url());
    socket.on("framesent", ({ payload }) => log.sent.push(JSON.parse(payload.toString())));
    socket.on("framereceived", ({ payload }) => log.received.push(JSON.parse(payload.toString())));
  });
  return log;
}

async function checkDriver(browser) {
  console.log(`\nDriver ${DRIVER} loses the signal`);
  const signal = await startProxy();
  const phone = await (await browser.newContext({ viewport: { width: 360, height: 740 } })).newPage();
  const log = record(phone);
  const press = (name) => phone.getByRole("button", { name, exact: true }).click({ timeout: 60_000 });

  await phone.goto(`${signal.url}/driver/${DRIVER}`);
  await press("Take over");
  await phone.getByText("Waiting for an order").waitFor();
  await until("the first GPS of the phone", async () => log.received.some((m) => m.type === "ack"));
  const order = await createOrder((await api(`/drivers/${DRIVER}`)).loc);
  await api(`/orders/${order.id}/assign`, { driver_id: DRIVER, source: "manual" });
  await press("Accept");
  await until("the order to be accepted", async () => (await api(`/drivers/${DRIVER}`)).status === "busy");

  await signal.cut(phone);
  const cutAt = Date.now();
  const before = sql(`SELECT last_seq FROM drivers WHERE id = '${DRIVER}'`)[0].last_seq;
  await phone.getByText("At the pickup").waitFor({ timeout: 120_000 });
  await press("Picked up");
  await phone.getByRole("button", { name: /Report a problem/ }).click();
  await phone.locator("form.note textarea").fill(NOTE);
  await phone.locator("form.note button[type=submit]").click();
  await phone.getByText("At the drop-off").waitFor({ timeout: 120_000 });
  await press("Delivered");
  await wait(2000);
  const waiting = await phone.locator(".band-offline strong").innerText();
  await phone.screenshot({ path: `${PICTURES}/1-driver-offline-queue.png` });
  const during = sql(`SELECT last_seq FROM drivers WHERE id = '${DRIVER}'`)[0].last_seq;
  const statusDuring = (await api("/orders")).find((o) => o.id === order.id).status;
  check("offline: the page counts what is waiting", /[1-9]\d* updates? waiting/.test(waiting), waiting);
  check("offline: nothing reached the server", during === before && statusDuring === "assigned", `order still ${statusDuring}`);

  const offlineS = Math.round((Date.now() - cutAt) / 1000);
  const sentBefore = log.sent.length;
  await signal.restore(phone);
  await until("the queue to start", async () => log.sent.length > sentBefore + 10);
  await signal.cut(phone); // the signal goes away again in the middle of the queue
  await wait(3000);
  await signal.restore(phone);
  await phone.reload(); // and the page is closed and opened again: the queue must be on the device, not in the page
  await press("Take over");
  await until("an empty queue", async () => (await queueOf(phone)).waiting === 0 && log.received.at(-1) !== undefined);
  await wait(3000);
  await phone.screenshot({ path: `${PICTURES}/2-driver-back-online.png` });
  await press("Give back to the simulator");
  await until("the release", async () => (await api(`/drivers/${DRIVER}`)).controller === "sim");

  const { highest } = await queueOf(phone);
  const items = new Map(log.sent.filter((m) => m.type === "queued").map((m) => [m.seq, m]));
  const seqs = [...items.keys()].sort((a, b) => a - b);
  const sends = log.sent.filter((m) => m.type === "queued").length;
  check("every number the device gave out was sent", seqs.length === highest && seqs.at(-1) === highest, `1 to ${highest}`);
  check("the server handled every number", sql(`SELECT last_seq FROM drivers WHERE id = '${DRIVER}'`)[0].last_seq === highest);

  const saved = sql(`SELECT seq, sim_ts FROM location_history WHERE driver_id = '${DRIVER}' AND source = 'device' ORDER BY id`);
  const gps = seqs.filter((seq) => items.get(seq).item.kind === "gps");
  const savedSeqs = saved.map((row) => row.seq);
  const lost = gps.filter((seq) => !savedSeqs.includes(seq));
  check("GPS: nothing lost", lost.length === 0, `${gps.length} on the device, ${saved.length} in the database`);
  check("GPS: nothing twice", new Set(savedSeqs).size === savedSeqs.length, `${sends - seqs.length} items were sent again`);
  const inOrder = saved.every((row, i) => i === 0 || (row.seq > saved[i - 1].seq && row.sim_ts >= saved[i - 1].sim_ts));
  check("GPS: saved in the order it was driven", inOrder);

  const steps = sql(`SELECT type, sim_ts FROM events WHERE payload->>'id' = '${order.id}' AND type LIKE 'order.%' ORDER BY event_id`);
  const names = steps.map((s) => s.type.replace("order.", ""));
  check("order steps: each one once and in order",
    names.join() === "created,assigned,accepted,picked_up,delivered", names.join(", "));
  const pressed = seqs.map((seq) => items.get(seq)).find((m) => m.item.kind === "delivered").sim_ts;
  const final = (await api("/orders")).find((o) => o.id === order.id);
  check("the order was delivered when the button was pressed, not when the signal came back",
    Date.parse(final.delivered_sim) === Date.parse(pressed), final.delivered_sim);
  await until("the incident", async () => (await api("/incidents")).some((i) => i.raw_text === NOTE), 40_000);
  const incidents = (await api("/incidents")).filter((i) => i.raw_text === NOTE && i.driver_id === DRIVER);
  check("the problem note became exactly one incident", incidents.length === 1, incidents.map((i) => i.id).join());
  signal.stop();
  return { offline_s: offlineS, items: highest, gps_points: gps.length, sent_again: sends - seqs.length, lost: lost.length };
}

/** The page writes "Order 2" for O00002. */
const readName = (id) => `Order ${Number(id.slice(1))}`;

/** What the browser keeps on the device. */
function queueOf(page) {
  return page.evaluate((driverId) => new Promise((done, fail) => {
    const request = indexedDB.open("fleet-driver");
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction(["outbox", "meta"]);
      const count = tx.objectStore("outbox").count();
      const meta = tx.objectStore("meta").get(driverId);
      tx.oncomplete = () => (request.result.close(), done({ waiting: count.result, highest: meta.result.highest_seq }));
    };
  }), DRIVER);
}

async function checkDispatcher(browser) {
  console.log("\nThe dispatcher loses the connection");
  const signal = await startProxy();
  const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const log = record(desk);
  const status = () => desk.getByRole("status", { name: "Connection" }).innerText();
  await desk.goto(signal.url);
  await until("a live page", async () => (await status()) === "Live");
  await until("the snapshot", async () => log.received.some((m) => m.type === "snapshot"));
  const place = { lat: 13.0827, lng: 80.2707 };
  await createOrder(place);
  await until("a live event", async () => log.received.some((m) => m.type === "event"));
  await until("the street map", async () => (await desk.locator("body").innerText()).includes("OpenFreeMap"));

  await signal.cut(desk);
  const lastSeen = Math.max(...log.received.map((m) => m.event_id ?? m.last_event_id ?? 0));
  const orders = [];
  for (let i = 0; i < 6; i += 1) orders.push(await createOrder(place));
  await api(`/orders/${orders[0].id}/cancel`, {});
  const free = (await api("/drivers")).filter((d) => d.online && d.status === "free" && d.controller === "sim");
  for (const i of [1, 2, 3]) await api(`/orders/${orders[i].id}/assign`, { driver_id: free[i].id, source: "manual" });
  await wait(12_000); // the drivers accept meanwhile
  await desk.screenshot({ path: `${PICTURES}/3-dispatcher-offline.png` });
  check("offline: the page says so", (await status()) !== "Live", await status());

  const from = log.received.length;
  const [{ newest }] = sql("SELECT max(event_id) AS newest FROM events"); // all of these must arrive
  await signal.restore(desk);
  await until("the page to reconnect", async () => (await status()) === "Live", 40_000);
  await until("the snapshot after it", async () => log.received.slice(from).some((m) => m.type === "snapshot"));
  await wait(1000);
  const after = log.received.slice(from);
  const got = after.filter((m) => m.type === "event").map((m) => m.event_id);
  const missed = sql(`SELECT event_id, type FROM events WHERE event_id > ${lastSeen} AND event_id <= ${Math.max(...got, newest)} ORDER BY event_id`);
  const expected = missed.map((e) => e.event_id);
  check("the page asked for what came after its last event", log.sockets.at(-1).endsWith(`last_event_id=${lastSeen}`), `event ${lastSeen}`);
  check("every missed event arrived once and in order", got.length >= 10 && got.join() === expected.join(),
    `${expected.length} in the database, ${got.length} on the page`);
  const table = new Map((await api("/orders")).map((o) => [o.id, o.status]));
  const shown = await desk.locator("body").innerText();
  const open = orders.filter((o) => table.get(o.id) !== "cancelled" && table.get(o.id) !== "delivered");
  check("the missed orders are on the screen", open.every((o) => shown.includes(readName(o.id))), open.map((o) => readName(o.id)).join(", "));
  await desk.screenshot({ path: `${PICTURES}/4-dispatcher-back-online.png` });
  signal.stop();
  return { missed_events: expected.length, received_events: got.length };
}

await mkdir(PICTURES, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const runAt = new Date().toISOString();
let driver, dispatcher;
try {
  driver = await checkDriver(browser);
  dispatcher = await checkDispatcher(browser);
} catch (error) {
  check("the run finished", false, error.message);
} finally {
  await browser.close();
}
await writeFile(RESULT, `${JSON.stringify({ run_at: runAt, driver, dispatcher, checks }, null, 2)}\n`);
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0); // after a failure the proxy may still be open
