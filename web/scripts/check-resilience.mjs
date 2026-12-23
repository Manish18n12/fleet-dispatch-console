/**
 * Checks in a real browser that the map survives restarts and bad GPS. The stack must be running.
 * It stops and starts the simulator and backend containers. From /web:  npm run check:resilience
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import WebSocket from "ws";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PAGE_URL = "http://localhost:5173/";
const INGEST_URL = "ws://localhost:8000/ws/ingest";
let failures = 0;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const compose = (...args) => execFileSync("docker", ["compose", ...args], { cwd: REPO, stdio: "pipe" });

function check(name, passed, detail = "") {
  if (!passed) failures += 1;
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
}

/** Sends one text on /ws/ingest and returns the reply. */
function sendBadGps(text) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(INGEST_URL);
    const timer = setTimeout(() => fail(new Error("no reply on /ws/ingest")), 5000);
    socket.on("open", () => socket.send(text));
    socket.on("message", (data) => {
      const reply = JSON.parse(data.toString());
      if (reply.type === "control") return; // every simulator first hears who drives which driver
      clearTimeout(timer);
      socket.close();
      done(reply);
    });
    socket.on("error", fail);
  });
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const consoleErrors = [];
  page.on("console", (message) => message.type() === "error" && consoleErrors.push(message.text()));
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  const received = () => page.evaluate(() => window.__fleetLatency.read().count);
  const status = () => page.getByRole("status", { name: "Connection" }).innerText();
  const online = async () => Number((await page.locator(".figure").innerText()).split(" ")[0]);
  const mapPicture = async () => (await page.locator(".map-canvas canvas").first().screenshot()).toString("base64");
  const moves = async () => {
    const before = await mapPicture();
    await wait(1500);
    return before !== (await mapPicture());
  };
  /** Waits until `count` more GPS points have arrived. Returns the seconds it took, or null. */
  async function gpsArrives(count = 100, limitMs = 40_000) {
    const start = Date.now();
    const target = (await received()) + count;
    while (Date.now() - start < limitMs) {
      if ((await received()) >= target) return ((Date.now() - start) / 1000).toFixed(1);
      await wait(200);
    }
    return null;
  }

  await page.goto(PAGE_URL);
  await page.waitForFunction(() => window.__fleetLatency?.read().count > 100, null, { timeout: 30_000 });
  await wait(4000);
  check("50 drivers online", (await online()) === 50, `${await online()} online`);
  check("drivers move on the map", await moves());
  check("no console errors in normal use", consoleErrors.length === 0, consoleErrors.join(" | "));

  for (const [name, text] of [
    ["not JSON", "hello"],
    ["latitude 95", JSON.stringify({ type: "gps_batch", sim_ts: "2026-12-23T09:00:00+05:30", sent_at: 1,
      points: [{ driver_id: "D0001", lat: 95, lng: 80, accuracy_m: 5 }] })],
    ["a date in 2090", JSON.stringify({ type: "gps_batch", sim_ts: "2090-01-01T00:00:00+05:30", sent_at: 1, points: [] })],
  ]) {
    const reply = await sendBadGps(text);
    check(`bad GPS refused: ${name}`, reply.type === "error", `${reply.code}: ${reply.message}`);
  }
  check("server still sends GPS after the bad messages", (await gpsArrives()) !== null);

  compose("stop", "-t", "1", "simulator");
  await wait(12_000);
  check("simulator stopped: page stays live, drivers fade to offline", (await status()) === "Live" && (await online()) === 0,
    `${await status()}, ${await online()} online`);
  compose("start", "simulator");
  const afterSimulator = await gpsArrives();
  check("simulator started: GPS flows again", afterSimulator !== null, `${afterSimulator} s`);
  check("drivers move again", (await moves()) && (await online()) >= 45, `${await online()} online`);

  consoleErrors.length = 0;
  compose("restart", "-t", "3", "backend");
  const afterBackend = await gpsArrives();
  check("backend restarted: page reconnects by itself", afterBackend !== null && (await status()) === "Live",
    `${afterBackend} s, ${await status()}`);
  check("drivers move again", await moves());
  console.log(`      console during the backend restart: ${consoleErrors.length ? [...new Set(consoleErrors)].join(" | ") : "clean"}`);
} finally {
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exitCode = failures ? 1 : 0;
