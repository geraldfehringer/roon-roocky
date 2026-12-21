// Read-only client for the Roon OS (ROCK) web interface on port 80.
// Only the status GET endpoints below are ever called. Everything else the
// Roon OS UI offers (reboot, reinstall, format, settings...) is unreachable from roocky.
export const ROCKOS_ENDPOINTS = Object.freeze({
  getstate: "/1/getstate",
  temp: "/1/temp",
  datausage: "/1/datausage",
  netdiag: "/1/netdiag",
  nethistory: "/1/nethistory"
});

const MAX_BYTES = 4 * 1024 * 1024;   // nethistory grows by ~120 B a minute
const CACHE_MS = 10_000;             // never ask the ROCK more than once per 10 s per endpoint
const cache = new Map();

export async function rockosGet(host, name, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const path = ROCKOS_ENDPOINTS[name];
  if (!path) throw Object.assign(new Error(`Unknown Roon OS endpoint: ${name}`), { code: 400 });
  const key = `${host}|${name}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`http://${host}${path}`, { method: "GET", signal: ctl.signal, redirect: "error" });
    if (!r.ok) throw Object.assign(new Error(`Roon OS answered ${r.status} for ${path}`), { code: 502 });
    const text = await r.text();
    if (text.length > MAX_BYTES) throw Object.assign(new Error(`Roon OS response for ${path} is too large`), { code: 502 });
    const data = JSON.parse(text);
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (e.name === "AbortError") throw Object.assign(new Error(`Roon OS web interface did not answer within ${timeoutMs / 1000} s`), { code: 504 });
    throw e.code ? e : Object.assign(new Error(`Roon OS web interface: ${e.message}`), { code: 502 });
  } finally { clearTimeout(t); }
}

export function _clearCache() { cache.clear(); }

const num = (v) => (v == null || v === "" || Number.isNaN(+v) ? null : +v);

// Turn the raw Roon OS answers into one small, serial-free summary for the browser.
export function summarizeRockOS({ getstate, temp, datausage, netdiag, nethistory } = {}, { now = Date.now() / 1000 } = {}) {
  const out = { readAt: new Date(now * 1000).toISOString() };
  const d = getstate?.data;
  if (d) {
    const st = d.state || {};
    out.system = {
      vendor: d.device_vendor || null, model: d.device_model || null,   // serial deliberately left out
      osVersion: d.device_display_version || null,
      roonVersion: st.roon_version || null,
      uptimeS: num(st.uptime), roonUptimeS: num(st.roon_uptime),
      roonRunning: !!st.roon_running, installDamaged: !!st.roon_install_damaged,
      storageUnmounted: !!st.roon_storage_unmounted, hasFfmpeg: !!st.has_ffmpeg,
      internalStorage: st.internal_storage ? { info: String(st.internal_storage.info || "").trim(), mounted: !!st.internal_storage.mounted, usedKiB: num(st.internal_storage.data_used), totalKiB: num(st.internal_storage.data_total) } : null,
      data: { usedKiB: num(st.data_used), totalKiB: num(st.data_total) },
      boot: st.boot_space ? { usedBytes: num(st.boot_space.used_bytes), sizeBytes: num(st.boot_space.size_bytes) } : null,
      usbDrives: Array.isArray(st.usb_drives) ? st.usb_drives.length : 0,
      tailscale: st.tailscale ? { installed: !!st.tailscale.installed, enabled: !!st.tailscale.enabled } : null,
      smb: st.smb ? { guest: !!st.smb.guest_access_enabled, smb1: !!st.smb.smb1_enabled } : null
    };
    out.interfaces = (d.interfaces || []).map((i) => ({ id: i.interface, name: i.name, dhcp: !!i.config?.use_dhcp, ip: i.state?.ip || null, netmask: i.state?.netmask || null, gateway: i.state?.gateway || null, dns: i.state?.dns || null }));
  }
  if (temp && temp.temperature != null) out.temp = { celsius: num(temp.temperature) / 1000, mhz: num(temp.freq) / 1000, maxMhz: num(temp.max_freq) / 1000 };
  if (datausage?.data) out.dataUsage = { measuredAt: datausage.data.measured_at ? new Date(datausage.data.measured_at).toISOString() : null, top: (datausage.data.directories || []).slice(0, 8).map((x) => ({ path: x.path, kib: num(x.kib) })) };
  if (netdiag?.data) out.netdiag = {
    verdict: netdiag.data.verdict ? { status: netdiag.data.verdict.status, title: netdiag.data.verdict.title, message: netdiag.data.verdict.message, firstFailing: netdiag.data.verdict.firstFailing ?? null } : null,
    stages: (netdiag.data.stages || []).map((s) => ({ key: s.key, label: s.label, status: s.status, primary: s.primary, detail: s.detail }))
  };
  if (nethistory?.interfaces) out.nethistory = summarizeNetHistory(nethistory, now);
  return out;
}

// Outage windows (every gateway ping lost), RTT stats and a 24 h strip per interface.
export function summarizeNetHistory(h, now = Date.now() / 1000) {
  const interval = num(h.interval_s) || 60;
  const res = {};
  for (const [ifname, samples] of Object.entries(h.interfaces || {})) {
    const s = (samples || []).filter((x) => x && num(x.t) != null).sort((a, b) => a.t - b.t);
    const windows = []; let cur = null;
    let partial = 0, linkDown = 0, err = 0, drop = 0;
    for (const x of s) {
      const sent = num(x.sent) || 0, lost = num(x.lost) || 0;
      const out = sent > 0 && lost >= sent;
      if (sent > 0 && lost > 0 && lost < sent) partial++;
      if (!num(x.link)) linkDown++;
      err += num(x.err) || 0; drop += num(x.drop) || 0;
      if (out) {
        if (cur && x.t - cur.lastT <= interval * 1.5) { cur.lastT = x.t; cur.samples++; if (!num(x.link)) cur.linkDown = true; }
        else { cur = { startT: x.t, lastT: x.t, samples: 1, linkDown: !num(x.link) }; windows.push(cur); }
      }
    }
    const day = s.filter((x) => x.t >= now - 86400);
    const rtts = day.map((x) => num(x.rtt)).filter((v) => v != null).sort((a, b) => a - b);
    const q = (p) => (rtts.length ? rtts[Math.min(rtts.length - 1, Math.floor(p * rtts.length))] : null);
    const iso = (t) => new Date(t * 1000).toISOString();
    res[ifname] = {
      from: s.length ? iso(s[0].t) : null, to: s.length ? iso(s[s.length - 1].t) : null, samples: s.length, intervalS: interval,
      outages: windows.map((w) => ({ start: iso(w.startT), end: iso(w.lastT + interval), minutes: Math.round((w.lastT + interval - w.startT) / 60), linkDown: w.linkDown })),
      outageMinutes: windows.reduce((a, w) => a + Math.round((w.lastT + interval - w.startT) / 60), 0),
      partialLossSamples: partial, linkDownSamples: linkDown, errors: err, drops: drop,
      rtt24h: { p50: q(0.5), p95: q(0.95), max: rtts.length ? rtts[rtts.length - 1] : null },
      strip24h: day.map((x) => [x.t, num(x.rtt), num(x.sent) > 0 ? (num(x.lost) || 0) / num(x.sent) : null])
    };
  }
  return res;
}

export async function readRockOS(host, opts = {}) {
  const raw = {}, errors = {};
  for (const name of Object.keys(ROCKOS_ENDPOINTS)) {   // one after the other, never in parallel
    try { raw[name] = await rockosGet(host, name, opts); } catch (e) { errors[name] = e.message; }
  }
  if (Object.keys(raw).length === 0) throw Object.assign(new Error(`Roon OS web interface not reachable on ${host}: ${Object.values(errors)[0]}`), { code: 502 });
  return { host, ...summarizeRockOS(raw), errors };
}
