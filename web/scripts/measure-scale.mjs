/**
 * Adds drivers step by step until the live map is too slow, and finds what gave up first.
 * The stack must be running and nothing else heavy on the computer. From /web:  npm run measure:scale
 *
 * Every step is a fresh simulator run. Two listeners measure at the same time: a real Chrome page with the map, and a
 * plain WebSocket. If only the page is slow, the browser is the limit; if both are, it is the server.
 */
import { execFile, execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { chromium } from "@playwright/test";
import WebSocket from "ws";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values: args } = parseArgs({
  options: {
    steps: { type: "string", default: "50,100,200,400,800,1600,3200,6400,9600,12800,16000,20000" },
    seconds: { type: "string", default: "60" },
    out: { type: "string", default: resolve(REPO, "docs/results/scale.json") },
  },
});
const SECONDS = Number(args.seconds);
const WARM_UP_S = 15; // the new drivers appear and the map settles
const LIMIT_MS = 2000; // from the brief: updates within 2 seconds
const TICK_MS = 1000; // the simulator must finish its own work in this time, or it is the weak part itself
const SPEED = 10;
const run = promisify(execFile);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const compose = (...command) => execFileSync("docker", ["compose", ...command], { cwd: REPO, stdio: "pipe", encoding: "utf8", maxBuffer: 1e8 });

function percentile(values, share) {
  if (values.length === 0) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return Math.round(ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * share))]);
}

/** A dispatcher without a screen: how old is each position when it arrives? */
function listen() {
  const heard = { latencies: [], points: 0, closed: 0, counting: false, stopped: false };
  let socket;
  const connect = () => {
    socket = new WebSocket("ws://localhost:8000/ws/dispatch");
    socket.on("message", (data) => {
      const now = Date.now();
      const message = JSON.parse(data.toString());
      if (message.type !== "locations") return;
      heard.points += message.drivers.length;
      if (heard.counting) for (const driver of message.drivers) heard.latencies.push(now - driver.sent_at);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (heard.stopped) return;
      heard.closed += 1;
      setTimeout(connect, 1000);
    });
  };
  connect();
  heard.stop = () => ((heard.stopped = true), socket.close());
  return heard;
}

/** CPU in percent of one core, sampled while the step runs: 100 means one core is full. */
async function sampleCpu(samples, isRunning) {
  while (isRunning()) {
    const { stdout } = await run("docker", ["stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}}"]);
    for (const line of stdout.trim().split("\n")) {
      const [name, cpu] = line.split(" ");
      const service = /fleet.*?(backend|db|web|simulator)/.exec(name)?.[1];
      if (service) (samples[service] ??= []).push(Number.parseFloat(cpu));
    }
  }
}

async function runStep(browser, drivers) {
  const startedAt = new Date().toISOString();
  const minutes = ((WARM_UP_S + SECONDS + 5) * SPEED) / 60;
  const simulator = run("docker", ["compose", "run", "--rm", "-T", "--no-deps", "simulator", "--scenario=scenarios/scale_test.json",
    `--drivers=${drivers}`, `--speed=${SPEED}`, `--duration-min=${minutes}`, "--backend=http://backend:8000", "--summary-file=/dev/stdout"],
    { cwd: REPO, maxBuffer: 1e8, timeout: (WARM_UP_S + SECONDS + 240) * 1000 });
  simulator.catch(() => {}); // awaited below; when the step fails earlier, that error is the one to report
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  let pageClosed = 0;
  page.on("websocket", (socket) => socket.on("close", () => (pageClosed += 1)));
  const cpu = {};
  let measuring = true;
  const heard = listen();
  try {
    await page.goto("http://localhost:5173/");
    await waitForDrivers(drivers);
    await wait(WARM_UP_S * 1000);
    await page.evaluate(() => window.__fleetLatency.reset());
    heard.counting = true;
    const sampler = sampleCpu(cpu, () => measuring);
    await wait(SECONDS * 1000);
    heard.counting = false;
    const inPage = await page.evaluate(() => window.__fleetLatency.read());
    measuring = false;
    await sampler;
    const { stdout, stderr } = await simulator;
    const summary = JSON.parse(stdout);
    const load = await settledLoad();
    await wait(1000);
    return judge({ startedAt, drivers, inPage, heard, cpu, summary, load, pageErrors, pageClosed, simulatorLog: stderr });
  } finally {
    measuring = false;
    heard.stop();
    await page.close();
  }
}

async function waitForDrivers(count) {
  for (let i = 0; i < 120; i += 1, await wait(500)) {
    const list = await fetch("http://localhost:8000/api/drivers").then((r) => r.json()).catch(() => []);
    if (list.length === count && list.some((d) => d.online)) return;
  }
  throw new Error(`The run with ${count} drivers did not start.`);
}

/** The backend may still be working through its backlog when the simulator has finished. */
async function settledLoad() {
  let load = await (await fetch("http://localhost:8000/api/admin/load")).json();
  let same = 0;
  for (let i = 0; i < 60; i += 1) {
    await wait(1000);
    const next = await (await fetch("http://localhost:8000/api/admin/load")).json();
    same = next.points_received === load.points_received ? same + 1 : 0;
    if (same === 3) return next; // one big batch alone can take more than a second
    load = next;
  }
  return load;
}

function judge({ startedAt, drivers, inPage, heard, cpu, summary, load, pageErrors, pageClosed, simulatorLog }) {
  const backendErrors = compose("logs", "--no-log-prefix", "--since", startedAt, "backend").split("\n")
    .filter((line) => / ERROR |Traceback/.test(line));
  const simulatorErrors = simulatorLog.split("\n").filter((line) => /closed|Could not|dropped|refused|not reachable/i.test(line));
  const cpuPct = Object.fromEntries(Object.entries(cpu).map(([name, values]) => [name,
    { avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length), max: Math.round(Math.max(...values)) }]));
  const step = {
    drivers,
    p50_ms: inPage.p50, p95_ms: inPage.p95, max_ms: inPage.max, samples: inPage.count,
    server_p95_ms: percentile(heard.latencies, 0.95),
    points_sent: summary.points_sent,
    lost_to_server: summary.points_sent - load.points_received,
    lost_to_page: load.points_moved - load.points_replaced - heard.points,
    replaced: load.points_replaced, // a newer position of the same driver came before the next send
    refused: load.points_refused,
    db_write_ms_p50: load.db_write_ms_p50, db_write_ms_p95: load.db_write_ms_p95,
    cpu_pct: cpuPct, backend_cpu_pct: cpuPct.backend?.avg ?? null,
    simulator_own_work_ms_p95: summary.move_ms_p95, simulator_tick_ms_p95: summary.tick_ms_p95,
    errors: [...new Set([...backendErrors, ...simulatorErrors, ...pageErrors])].slice(0, 5),
    listener_closed: heard.closed, page_closed: pageClosed,
  };
  const why = [];
  if (step.simulator_own_work_ms_p95 > TICK_MS) why.push(`the simulator needs ${step.simulator_own_work_ms_p95} ms for one second of driving, so it is the limit here, not the server`);
  if (step.p95_ms === null) why.push("the page got no position at all");
  if (step.p95_ms > LIMIT_MS) why.push(`page p95 ${step.p95_ms} ms is over ${LIMIT_MS} ms`);
  if (step.server_p95_ms > LIMIT_MS) why.push(`server p95 ${step.server_p95_ms} ms is over ${LIMIT_MS} ms`);
  if (step.errors.length) why.push(`errors: ${step.errors[0].slice(0, 160)}`);
  if (step.listener_closed) why.push("the server closed a slow connection");
  if (step.lost_to_page !== 0) why.push(`${step.lost_to_page} positions never reached the page`);
  if (step.refused) why.push(`the server refused ${step.refused} points`);
  if (step.page_closed) why.push("the page lost its connection");
  if (step.lost_to_server > 0) why.push(`${step.lost_to_server} points never reached the server`);
  return { ...step, failed_because: why };
}

compose("stop", "-t", "1", "simulator"); // the normal shift would be a second load
await wait(12_000); // its 50 drivers must be offline before the first step looks for new ones
const browser = await chromium.launch({ channel: "chrome" });
const steps = [];
const result = { run_at: new Date().toISOString(), speed: SPEED, seconds_per_step: SECONDS,
  computer: `${cpus()[0].model.trim()}, ${cpus().length} threads, ${Math.round(totalmem() / 2 ** 30)} GB`, steps, broke_at: null, what_broke: null };
try {
  for (const drivers of args.steps.split(",").map(Number)) {
    const step = await runStep(browser, drivers).catch((error) => ({ drivers, failed_because: [error.message.slice(0, 300)] }));
    steps.push(step);
    console.log(JSON.stringify(step));
    if (step.failed_because.length) {
      result.broke_at = drivers;
      result.what_broke = step.failed_because.join("; ");
    }
    await writeFile(args.out, `${JSON.stringify(result, null, 2)}\n`);
    if (result.broke_at) break;
  }
} finally {
  await browser.close();
  compose("start", "simulator"); // back to the normal shift with 50 drivers
}
