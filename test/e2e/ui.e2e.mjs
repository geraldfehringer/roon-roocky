// End-to-end UI test against a fake Roon Core (test/e2e/fake-core.mjs).
// Needs dev dependencies:  npm install  (ws, playwright)  and a Chrome/Chromium.
// Run:  npm run test:e2e   (set CHROME=/path/to/chrome to pick the browser)
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const root = new URL("../..", import.meta.url).pathname;
const procs = [
  spawn("node", ["probe/src/server.mjs"], { cwd: root, env: { ...process.env, ROOCKY_PORT: "8687" }, stdio: "ignore" }),
  spawn("node", ["test/e2e/fake-core.mjs"], { cwd: root, stdio: "ignore" })
];
const stop = () => procs.forEach((p) => p.kill());
const fail = (m) => { console.error("FAIL:", m); stop(); process.exit(1); };
await new Promise((r) => setTimeout(r, 1000));

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const p = await browser.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
try {
  await p.goto("http://localhost:8687/");
  await p.fill("#host", "127.0.0.1");
  await p.click("#connectBtn");
  await p.waitForFunction(() => document.getElementById("corePill").className.includes("ok"), null, { timeout: 8000 });

  await p.evaluate(() => (location.hash = "#latency"));
  await p.fill("#latCount", "40"); await p.fill("#latInt", "20");
  await p.click("#latRun");
  await p.waitForFunction(() => !document.getElementById("latRun").disabled, null, { timeout: 20000 });
  if ((await p.textContent("#latLoss")) !== "0") fail("latency timeouts");

  // the fake core stops sending position ticks for ~5 s after 6 s: roocky must flag a stall
  await p.evaluate(() => (location.hash = "#soak"));
  await p.click("#soakRun");
  await p.waitForTimeout(13000);
  await p.click("#soakStop");
  const soak = await p.textContent("#soakTable tbody");
  if (!/stalls/.test(soak)) fail("stall not detected: " + soak);

  await p.evaluate(() => (location.hash = "#transport"));
  await p.fill("#trCycles", "1");
  await p.click("#trRun");
  await p.waitForFunction(() => !document.getElementById("trRun").disabled, null, { timeout: 40000 });
  if ((await p.textContent("#trSound")) === "–") fail("no time-to-sound measured");

  // Stop must end a long run quickly and leave the zone playing
  await p.fill("#trCycles", "50");
  await p.click("#trRun");
  await p.waitForTimeout(1500);
  if (await p.isDisabled("#trStop")) fail("Stop not enabled during transport test");
  await p.click("#trStop");
  await p.waitForFunction(() => !document.getElementById("trRun").disabled, null, { timeout: 15000 });
  if (!/Stopped after/.test(await p.textContent("#trMsg"))) fail("stop message missing: " + (await p.textContent("#trMsg")));
  if (!(await p.isDisabled("#trStop"))) fail("Stop still enabled after stop");

  await p.evaluate(() => (location.hash = "#signal"));
  await p.click("#sigPlay");
  await p.waitForTimeout(1500);
  if (!/Playing/.test(await p.textContent("#sigPlayOut"))) fail("browse/play failed");

  if (errors.length) fail(errors.join("; "));
  console.log("e2e ok");
} finally {
  await browser.close();
  stop();
}
