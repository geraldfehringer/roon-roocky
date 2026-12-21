// roocky probe — tiny HTTP server: serves the web app and the tests a browser can't run.
// No dependencies; Node 20+.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discover, portMap, tcpRtt, ping, isPrivateIPv4 } from "./net.mjs";
import { listLoopbacks, capture } from "./capture.mjs";
import { readRockOS } from "./rockos.mjs";

const VERSION = "1.0.0";
const PORT = +(process.env.ROOCKY_PORT || 8686);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = process.env.ROOCKY_WEB || path.resolve(HERE, "../../web");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

function send(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}
async function body(req) {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 1e5) throw new Error("body too large"); }
  return s ? JSON.parse(s) : {};
}
function target(b) {
  if (!isPrivateIPv4(b.host)) throw Object.assign(new Error("Only private LAN IPv4 addresses can be tested (e.g. 192.168.x.x)"), { code: 400 });
  return b.host;
}
let busy = false; // one heavy test at a time keeps measurements clean
async function exclusive(fn) {
  if (busy) throw Object.assign(new Error("Another probe test is running; try again in a moment"), { code: 409 });
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

const routes = {
  "GET /api/health": async () => ({ roocky: true, version: VERSION, node: process.version, capabilities: { sood: true, ping: true, alsa: await fs.access("/proc/asound/cards").then(() => true, () => false) } }),
  "POST /api/discover": async (b) => exclusive(() => discover(b.host && isPrivateIPv4(b.host) ? b.host : null, Math.min(10000, b.timeoutMs || 3000))),
  "POST /api/ports": async (b) => exclusive(() => portMap(target(b))),
  "POST /api/tcprtt": async (b) => exclusive(() => tcpRtt(target(b), Math.min(65535, b.port | 0 || 9330), Math.min(1000, b.count || 100), Math.max(20, b.intervalMs || 100))),
  "POST /api/ping": async (b) => exclusive(() => ping(target(b), Math.min(1000, b.count || 100), Math.max(200, b.intervalMs || 200))),
  // Read-only Roon OS status (system, temperature, storage, network check and history).
  "POST /api/rockos": async (b) => exclusive(() => readRockOS(target(b))),
  "GET /api/alsa": async () => ({ cards: await listLoopbacks() }),
  "POST /api/capture": async (b) => exclusive(() => capture(String(b.card || "").replace(/[^A-Za-z0-9_]/g, ""), b.seconds || 10))
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const route = routes[`${req.method} ${url.pathname}`];
  if (route || url.pathname.startsWith("/api/")) {
    // The API is only for the roocky page this probe serves. Refuse requests that another web
    // page (any other origin) makes through the user's browser, and anything that isn't JSON.
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, { error: "cross-origin requests are not allowed" });
    if (req.method === "POST" && !String(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, { error: "send application/json" });
    if (!route) return send(res, 404, { error: "not found" });
    try { send(res, 200, await route(req.method === "POST" ? await body(req) : {})); }
    catch (e) { send(res, e.code && Number.isInteger(e.code) ? e.code : 500, { error: e.message }); }
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 404, { error: "not found" });
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = path.resolve(WEB, "." + p);
  if (file !== WEB && !file.startsWith(WEB + path.sep)) return send(res, 403, { error: "forbidden" });
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch (_) { send(res, 404, { error: "not found" }); }
});

server.listen(PORT, process.env.ROOCKY_BIND || "0.0.0.0", () => console.log(`roocky probe ${VERSION} on port ${server.address().port}`));
export { server };
