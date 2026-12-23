/**
 * Measures map latency in a real browser and saves the numbers and a screenshot.
 * The stack must be running. From /web:  npm run measure:latency -- --minutes 5
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values: args } = parseArgs({
  options: {
    minutes: { type: "string", default: "5" },
    url: { type: "string", default: "http://localhost:5173/" },
    out: { type: "string", default: resolve(REPO, "docs/results/latency.json") },
    screenshot: { type: "string", default: resolve(REPO, "docs/screenshots/live-map.png") },
  },
});
const minutes = Number(args.minutes);
if (!(minutes > 0)) throw new Error("--minutes must be a number above 0");

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problems = [];
  let snapshotDrivers = 0;
  let speed = null;
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(payload.toString());
      if (message.type === "snapshot") snapshotDrivers = message.drivers.length;
      if (message.speed) speed = message.speed;
    }),
  );

  await page.goto(args.url);
  await page.waitForFunction(() => window.__fleetLatency?.read().count > 0, null, { timeout: 60_000 });
  await page.waitForTimeout(5_000); // let the map tiles finish loading before counting
  await page.evaluate(() => window.__fleetLatency.reset());

  const startedAt = Date.now();
  while (Date.now() - startedAt < minutes * 60_000) {
    await page.waitForTimeout(Math.min(30_000, minutes * 60_000 - (Date.now() - startedAt)) || 1);
    const { count, p50, p95, max } = await page.evaluate(() => window.__fleetLatency.read());
    console.log(`${Math.round((Date.now() - startedAt) / 1000)} s: ${count} samples, p50 ${p50}, p95 ${p95}, max ${max} ms`);
  }

  const stats = await page.evaluate(() => window.__fleetLatency.read());
  const result = {
    run_at: new Date(startedAt).toISOString(),
    drivers: snapshotDrivers,
    speed,
    duration_s: Math.round((Date.now() - startedAt) / 1000),
    samples: stats.count,
    p50_ms: stats.p50,
    p95_ms: stats.p95,
    max_ms: stats.max,
    negative_samples: stats.negative,
    console_errors: problems.length,
  };
  await mkdir(dirname(args.screenshot), { recursive: true });
  await mkdir(dirname(args.out), { recursive: true });
  await page.screenshot({ path: args.screenshot });
  await writeFile(args.out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  problems.forEach((problem) => console.log("console error:", problem));
} finally {
  await browser.close();
}
