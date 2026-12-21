import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const PORT = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${PORT}`;
let proc;
before(async () => {
  proc = spawn(process.execPath, ["probe/src/server.mjs"], { env: { ...process.env, ROOCKY_PORT: String(PORT), ROOCKY_BIND: "127.0.0.1" }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) { try { await fetch(base + "/api/health"); return; } catch (_) { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => proc.kill());

test("same-origin API calls work and carry no CORS wildcard", async () => {
  const r = await fetch(base + "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

test("other web pages cannot drive the probe through the browser", async () => {
  const r = await fetch(base + "/api/ports", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: '{"host":"192.168.1.1"}' });
  assert.equal(r.status, 403);
  const t = await fetch(base + "/api/ports", { method: "POST", headers: { "content-type": "text/plain" }, body: '{"host":"192.168.1.1"}' });
  assert.equal(t.status, 415);
});

test("static files cannot escape the web folder and fonts are local", async () => {
  const r = await fetch(base + "/..%2fprobe/src/server.mjs");
  assert.notEqual(r.status, 200);
  const f = await fetch(base + "/fonts/Geist-Variable.woff2");
  assert.equal(f.status, 200);
  assert.equal(f.headers.get("content-type"), "font/woff2");
  const h = await fetch(base + "/fonts/Geist-Variable.woff2", { method: "HEAD" });
  assert.equal(h.status, 200);
  const html = await (await fetch(base + "/")).text();
  assert.ok(!/https?:\/\/(?!github\.com)[^"' ]+\.(googleapis|gstatic)/.test(html), "no third-party assets");
});
