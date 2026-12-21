// roocky probe — network tests: SOOD discovery, TCP port map, TCP connect RTT, ICMP ping.
import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const SOOD_PORT = 9003;
const SOOD_MCAST = "239.255.90.90";
const CORE_SERVICE_ID = "00720724-5143-4a9b-abac-0e50cba674bb"; // Roon Core, from node-roon-api

/** Only private, loopback and link-local IPv4 targets, so the probe can't be used to scan the internet. */
export function isPrivateIPv4(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip || "");
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  if ([m[1], m[2], m[3], m[4]].some((x) => +x > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function soodQuery(props) {
  const buf = Buffer.alloc(2048);
  buf.write("SOOD", 0); buf[4] = 2; buf.write("Q", 5);
  let pos = 6;
  for (const [k, v] of Object.entries(props)) {
    const kl = buf.write(k, pos + 1); buf[pos] = kl; pos += 1 + kl;
    const vl = buf.write(String(v), pos + 2); buf[pos] = vl >> 8; buf[pos + 1] = vl & 255; pos += 2 + vl;
  }
  return buf.subarray(0, pos);
}

export function soodParse(buf, rinfo) {
  if (buf.length < 6 || buf.toString("utf8", 0, 4) !== "SOOD" || buf[4] !== 2) return null;
  const msg = { from: { ip: rinfo.address, port: rinfo.port }, type: buf.toString("utf8", 5, 6), props: {} };
  let pos = 6;
  while (pos < buf.length) {
    const nl = buf[pos++]; if (!nl || pos + nl > buf.length) return null;
    const name = buf.toString("utf8", pos, pos + nl); pos += nl;
    const vl = (buf[pos] << 8) | buf[pos + 1]; pos += 2;
    let val = null;
    if (vl === 65535) val = null; else if (vl === 0) val = ""; else { if (pos + vl > buf.length) return null; val = buf.toString("utf8", pos, pos + vl); pos += vl; }
    msg.props[name] = val;
  }
  if (msg.props._replyaddr) { msg.from.ip = msg.props._replyaddr; delete msg.props._replyaddr; }
  if (msg.props._replyport) { msg.from.port = msg.props._replyport; delete msg.props._replyport; }
  return msg;
}

function broadcastAddrs() {
  const out = new Set(["255.255.255.255"]);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family !== "IPv4" || a.internal) continue;
    const ip = a.address.split(".").map(Number), mask = a.netmask.split(".").map(Number);
    out.add(ip.map((o, i) => o | (~mask[i] & 255)).join("."));
  }
  return [...out];
}

/** One socket per method so every answer is attributed to the way it was asked. */
function soodVia(method, targets, timeoutMs) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const found = new Map();
    sock.on("message", (buf, rinfo) => {
      const m = soodParse(buf, rinfo);
      if (!m || m.type !== "R" || m.props.service_id !== CORE_SERVICE_ID) return;
      const id = m.props.unique_id || m.from.ip;
      if (!found.has(id)) found.set(id, { ip: m.from.ip, name: m.props.name, display_version: m.props.display_version, http_port: m.props.http_port, unique_id: m.props.unique_id, rttMs: Date.now() - t0, props: m.props });
    });
    sock.on("error", () => {});
    let t0 = Date.now();
    sock.bind(0, () => {
      try { sock.setBroadcast(true); sock.setMulticastTTL(1); } catch (_) {}
      const pkt = soodQuery({ query_service_id: CORE_SERVICE_ID, _tid: randomUUID() });
      t0 = Date.now();
      // ask twice, UDP can drop
      for (const delay of [0, 400]) setTimeout(() => { for (const t of targets) sock.send(pkt, SOOD_PORT, t, () => {}); }, delay);
      setTimeout(() => { try { sock.close(); } catch (_) {} resolve([...found.values()]); }, timeoutMs);
    });
  });
}

export async function discover(host, timeoutMs = 3000) {
  const t0 = Date.now();
  const [multicast, broadcast, unicast] = await Promise.all([
    soodVia("multicast", [SOOD_MCAST], timeoutMs),
    soodVia("broadcast", broadcastAddrs(), timeoutMs),
    host ? soodVia("unicast", [host], timeoutMs) : Promise.resolve([])
  ]);
  return { multicast, broadcast, unicast, elapsedMs: Date.now() - t0 };
}

export function tcpConnect(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const s = net.connect({ host, port });
    const done = (open, error) => { s.destroy(); resolve({ port, open, ms: open ? Number(process.hrtime.bigint() - t0) / 1e6 : null, error }); };
    s.setTimeout(timeoutMs, () => done(false, "timeout (filtered?)"));
    s.once("connect", () => done(true, null));
    s.once("error", (e) => done(false, e.code || e.message));
  });
}

export const DEFAULT_PORTS = [22, 80, 139, 443, 445, 8080, 9100, 9101, 9150, 9200, ...Array.from({ length: 10 }, (_, i) => 9330 + i), 55000];

export async function portMap(host, ports = DEFAULT_PORTS) {
  const results = [];
  for (let i = 0; i < ports.length; i += 8) results.push(...(await Promise.all(ports.slice(i, i + 8).map((p) => tcpConnect(host, p)))));
  return { host, results };
}

export async function tcpRtt(host, port, count = 100, intervalMs = 100) {
  const samples = [];
  for (let i = 0; i < count; i++) {
    const t = Date.now();
    const r = await tcpConnect(host, port, 1500);
    samples.push(r.open ? r.ms : null);
    await new Promise((res) => setTimeout(res, Math.max(0, intervalMs - (Date.now() - t))));
  }
  return { host, port, samples };
}

export function parsePing(text, count) {
  const samples = new Array(count).fill(null);
  for (const m of text.matchAll(/icmp_seq=(\d+).*?time[=<]([\d.]+)\s*ms/g)) {
    const i = +m[1] - 1; if (i >= 0 && i < count) samples[i] = +m[2];
  }
  return samples;
}

export function ping(host, count = 100, intervalMs = 200) {
  return new Promise((resolve, reject) => {
    const iv = Math.max(0.2, intervalMs / 1000).toString();
    const p = spawn("ping", ["-n", "-c", String(count), "-i", iv, "-W", "1", host]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("error", (e) => reject(new Error("ping is not available: " + e.message)));
    p.on("close", () => resolve({ host, samples: parsePing(out, count), raw: out.split("\n").slice(-4).join("\n") }));
  });
}
