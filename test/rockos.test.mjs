import { test } from "node:test";
import assert from "node:assert/strict";
import { readRockOS, summarizeNetHistory, ROCKOS_ENDPOINTS, _clearCache } from "../probe/src/rockos.mjs";

// Shapes as served by Roon OS 3.1 (values generic).
const T0 = 1797523932;
const sample = (i, o = {}) => ({ t: T0 + i * 60, link: 1000, rx: 1500, tx: 1500, err: 0, drop: 0, gw: "192.168.1.1", sent: 5, lost: 0, rtt: 2 + (i % 3), ...o });
const FIX = {
  "/1/getstate": { status: "Success", api_version: 3, data: {
    device_vendor: "Roon Labs", device_model: "Roon Optimized Core Kit", device_serial: "SERIAL-SECRET", device_display_version: "3.1 (build 292) production",
    state: { roon_running: true, uptime: "299", roon_uptime: "291", roon_version: "2.76 (build 1736) production", has_ffmpeg: true, data_used: 191680, data_total: 450942796,
      boot_space: { size_bytes: 16864202752, used_bytes: 681897984 }, internal_storage: { id: "sda", info: "1000GB, SSD ", mounted: true, data_used: 24, data_total: 968861072 },
      usb_drives: [], tailscale: { installed: true, enabled: false }, smb: { guest_access_enabled: true, smb1_enabled: false } },
    interfaces: [{ interface: "eth0", name: "Ethernet", config: { use_dhcp: true }, state: { ip: "192.168.1.50", netmask: "255.255.255.0", gateway: "192.168.1.1", dns: "192.168.1.1" } }] } },
  "/1/temp": { status: "Success", temperature: 35000, freq: 400000, max_freq: 5000000 },
  "/1/datausage": { status: "Success", data: { measured_at: 1797868284198, directories: [{ path: "Codecs", kib: 77964 }, { path: "RoonServer/Cache", kib: 58056 }] } },
  "/1/netdiag": { status: "Success", data: { stages: [{ key: "link", label: "Link", status: "ok", primary: "Wired", detail: "1 Gbps · full duplex" }], verdict: { status: "ok", firstFailing: null, title: "Network healthy", message: "ok" }, raw: { mac: null } } },
  "/1/nethistory": { status: "Success", interval_s: 60, now: T0 + 600, interfaces: { eth0: [
    sample(0, { rx: null, tx: null, err: null, drop: null }), sample(1), sample(2, { lost: 5, rtt: null }), sample(3, { lost: 5, rtt: null }), sample(4), sample(5, { lost: 2 }), sample(6, { lost: 5, rtt: null }), sample(7)
  ] } }
};

function stub(calls) {
  return async (url, init) => {
    calls.push([init?.method, new URL(url).pathname]);
    const body = FIX[new URL(url).pathname];
    return { ok: !!body, status: body ? 200 : 404, text: async () => JSON.stringify(body) };
  };
}

test("Roon OS reader only issues GETs to the status allowlist, one by one", async () => {
  _clearCache();
  const calls = [];
  const r = await readRockOS("192.168.1.50", { fetchImpl: stub(calls) });
  assert.deepEqual(calls, Object.values(ROCKOS_ENDPOINTS).map((p) => ["GET", p]));
  for (const p of Object.values(ROCKOS_ENDPOINTS)) assert.match(p, /^\/1\/(getstate|temp|datausage|netdiag|nethistory)$/);
  assert.deepEqual(r.errors, {});
  assert.equal(r.system.model, "Roon Optimized Core Kit");
  assert.equal(r.system.uptimeS, 299);
  assert.equal(r.temp.celsius, 35);
  assert.equal(r.temp.maxMhz, 5000);
  assert.equal(r.netdiag.verdict.title, "Network healthy");
  assert.equal(r.interfaces[0].ip, "192.168.1.50");
  assert.ok(!JSON.stringify(r).includes("SERIAL-SECRET"), "serial must never leave the probe");
});

test("repeat reads within 10 s come from the cache", async () => {
  _clearCache();
  const calls = [];
  await readRockOS("192.168.1.50", { fetchImpl: stub(calls) });
  await readRockOS("192.168.1.50", { fetchImpl: stub(calls) });
  assert.equal(calls.length, Object.keys(ROCKOS_ENDPOINTS).length);
});

test("net history: outage windows, partial loss and RTT", () => {
  const h = summarizeNetHistory(FIX["/1/nethistory"], T0 + 600).eth0;
  assert.equal(h.samples, 8);
  assert.deepEqual(h.outages.map((o) => o.minutes), [2, 1]);
  assert.equal(h.outages[0].start, new Date((T0 + 120) * 1000).toISOString());
  assert.equal(h.outageMinutes, 3);
  assert.equal(h.partialLossSamples, 1);
  assert.equal(h.outages[0].linkDown, false);
  assert.equal(h.rtt24h.max, 4);
  assert.equal(h.strip24h.length, 8);
});
