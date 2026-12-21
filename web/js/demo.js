/* roocky — demo mode. Everything here is generated in the browser and is labelled as demo data in the UI.
 * It exists so the interface can be explored without a Roon Core. It never mixes with real results. */
(function (global) {
  "use strict";

  const rnd = (a, b) => a + Math.random() * (b - a);
  // log-normal-ish latency sample
  const lat = (base, spread) => base * Math.exp(rnd(-0.3, 0.3) + (Math.random() < 0.03 ? rnd(0.8, 2.5) : 0)) + rnd(0, spread);

  function mkZone(id, name, state, track, dur, opts = {}) {
    return {
      zone_id: id, display_name: name, state,
      outputs: [{ output_id: "o-" + id, zone_id: id, display_name: name, volume: opts.fixed ? undefined : { type: "number", value: 42, min: 0, max: 100 }, source_controls: [{ display_name: name, status: "selected" }] }],
      now_playing: { seek_position: Math.floor(rnd(0, dur * 0.5)), length: dur, one_line: { line1: track }, three_line: { line1: track.split(" – ")[0], line2: track.split(" – ")[1] || "" } },
      is_play_allowed: true, is_pause_allowed: true, is_seek_allowed: true,
      _demo: opts
    };
  }

  class DemoSession extends EventTarget {
    constructor() {
      super();
      this.phase = "idle";
      this.zones = {}; this.outputs = {};
      this.conn = { bytesIn: 0, bytesOut: 0, connectMs: 0 };
      this.timers = [];
    }
    emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
    log(level, text) { this.emit("log", { level, text, t: Date.now() }); }
    setPhase(p, text) { this.phase = p; this.emit("state", { phase: p, text }); }
    setStatus() {}
    async connect() {
      this.setPhase("connecting", "Demo: pretending to connect");
      await new Promise((r) => setTimeout(r, 400));
      this.coreInfo = { core_id: "demo-core", display_name: "ROCK (demo)", display_version: "2.x demo" };
      this.core = this.coreInfo;
      this.conn.connectMs = rnd(3, 9);
      const zs = [
        mkZone("z1", "roocky-ideon", "playing", "roocky tone 96 kHz 24-bit – roocky", 60, { fixed: true, flaky: 0 }),
        mkZone("z2", "roocky-eversolo", "playing", "Kind of Blue – So What", 562, { flaky: 0.012 }),
        mkZone("z3", "roocky-nadac", "playing", "Bach Partitas – BWV 1004 Chaconne", 840, { fixed: true, flaky: 0.002 }),
        mkZone("z4", "roocky-antipodes", "playing", "Night Lights – Wave", 291, { flaky: 0.004 }),
        mkZone("z5", "Living Room", "paused", "Heima – Svefn-g-englar", 600, {})
      ];
      zs.forEach((z) => { this.zones[z.zone_id] = z; this.outputs[z.outputs[0].output_id] = z.outputs[0]; });
      this.setPhase("ready", "Demo Core ready");
      this.emit("zones", { zones: this.zones, change: null, t: performance.now() });
      this.emit("outputs", { outputs: this.outputs, change: null });
      this.log("info", "Demo mode: generated zones, nothing is real");
      this.timers.push(setInterval(() => this._tick(), 1000));
      return { connectMs: this.conn.connectMs, core: this.core, registryRtt: rnd(2, 6) };
    }
    _tick() {
      for (const z of Object.values(this.zones)) {
        if (z._stallUntil && Date.now() < z._stallUntil) continue;
        if (z._stallUntil) { z._stallUntil = 0; }
        if (z.state === "loading") { z.state = "playing"; this.emit("zones", { zones: this.zones, change: { zones_changed: [z] } }); continue; }
        if (z.state !== "playing") continue;
        if (Math.random() < (z._demo.flaky || 0)) { z._stallUntil = Date.now() + rnd(3500, 7000); continue; }
        // jittered delivery of the tick
        setTimeout(() => {
          const np = z.now_playing;
          np.seek_position += 1;
          if (np.seek_position >= np.length) {
            np.seek_position = 0;
            z.state = "loading";
            this.emit("zones", { zones: this.zones, change: { zones_changed: [z] } });
            return;
          }
          this.emit("seek", { zone_id: z.zone_id, seek_position: np.seek_position, t: performance.now() });
        }, rnd(0, 40));
      }
    }
    async ping() { const r = lat(3.2, 0.6); await new Promise((res) => setTimeout(res, r)); return r; }
    async control(zoneId, c) {
      const z = this.zones[zoneId];
      await new Promise((r) => setTimeout(r, lat(4, 1)));
      if (c === "pause" || c === "stop") { z.state = "paused"; setTimeout(() => this.emit("zones", { zones: this.zones, change: { zones_changed: [z] } }), rnd(40, 120)); }
      if (c === "play") {
        z.state = "loading";
        this.emit("zones", { zones: this.zones, change: { zones_changed: [z] } });
        setTimeout(() => { z.state = "playing"; this.emit("zones", { zones: this.zones, change: { zones_changed: [z] } }); }, rnd(250, 700));
      }
      return { msg: { name: "Success" } };
    }
    async seek(zoneId, how, s) {
      const z = this.zones[zoneId];
      await new Promise((r) => setTimeout(r, lat(4, 1)));
      z.now_playing.seek_position = how === "absolute" ? Math.max(0, Math.min(z.now_playing.length - 5, s)) : Math.min(z.now_playing.length - 5, z.now_playing.seek_position + s);
      return { msg: { name: "Success" } };
    }
    async playSearch(zoneId, q) { await new Promise((r) => setTimeout(r, 600)); return { ok: true, action: "none", title: q + " (demo)" }; }
    disconnect() { this.timers.forEach(clearInterval); this.timers = []; this.zones = {}; this.outputs = {}; this.setPhase("idle", "Demo ended"); }
    zoneList() { return Object.values(this.zones).sort((a, b) => a.display_name.localeCompare(b.display_name)); }
    outputList() { return Object.values(this.outputs); }
  }

  const DemoProbe = {
    async health() { return { ok: true, demo: true, version: "demo", capabilities: { sood: true, ping: true, alsa: true } }; },
    async discover(host) {
      await new Promise((r) => setTimeout(r, 1200));
      return { multicast: [{ ip: host, name: "ROCK (demo)", display_version: "2.x", http_port: "9330", unique_id: "demo" }], unicast: [{ ip: host, name: "ROCK (demo)", http_port: "9330" }], broadcast: [{ ip: host, name: "ROCK (demo)" }], elapsedMs: 1500 };
    },
    async ports(host) {
      await new Promise((r) => setTimeout(r, 800));
      const open = [80, 139, 445, 9330, 9331, 9332, 55000];
      const list = [22, 80, 139, 445, 9100, 9101, 9150, 9200, 9330, 9331, 9332, 9333, 9334, 9335, 9336, 9337, 9338, 9339, 55000];
      return { host, results: list.map((p) => ({ port: p, open: open.includes(p), ms: open.includes(p) ? rnd(0.4, 1.4) : null, error: open.includes(p) ? null : "ECONNREFUSED" })) };
    },
    async ping() { const s = Array.from({ length: 100 }, () => (Math.random() < 0.01 ? null : lat(0.45, 0.2))); return { samples: s }; },
    async tcp() { return { samples: Array.from({ length: 100 }, () => lat(0.7, 0.3)) }; },
    async alsa() {
      return { cards: [
        { id: "RkIdeon", index: 10, playback: { state: "RUNNING", format: "S32_LE", rate: 96000, channels: 2 } },
        { id: "RkEverso", index: 11, playback: { state: "RUNNING", format: "S24_LE", rate: 384000, channels: 2 } },
        { id: "RkNadac", index: 12, playback: { state: "RUNNING", format: "DSD_U32_BE", rate: 352800, channels: 2 } },
        { id: "RkAntip", index: 13, playback: { state: "closed" } }
      ] };
    },
    async rockos() {
      await new Promise((r) => setTimeout(r, 900));
      const now = Math.floor(Date.now() / 1000), iso = (t) => new Date(t * 1000).toISOString();
      const strip = []; for (let t = now - 86400; t <= now; t += 60) { const out = t > now - 30000 && t < now - 28200; strip.push([t, out ? null : lat(2.1, 0.4), out ? 1 : 0]); }
      return { host: "192.168.1.50", demo: true, readAt: iso(now), errors: {},
        system: { vendor: "Roon Labs", model: "ROCK (demo)", osVersion: "3.1 (demo)", roonVersion: "2.x (demo)", uptimeS: 86400 * 3 + 7200, roonUptimeS: 86400 * 3 + 7100, roonRunning: true, installDamaged: false, storageUnmounted: false,
          internalStorage: { info: "1 TB SSD (demo)", mounted: true }, data: { usedKiB: 191680, totalKiB: 450942796 }, boot: { usedBytes: 0.7e9, sizeBytes: 16.9e9 }, usbDrives: 0 },
        temp: { celsius: 38, mhz: 800, maxMhz: 5000 },
        netdiag: { verdict: { status: "ok", title: "Network healthy (demo)" }, stages: [
          { label: "Link", status: "ok", primary: "Wired", detail: "1 Gbps · full duplex" }, { label: "IP Address", status: "ok", primary: "192.168.1.50", detail: "DHCP · /24" },
          { label: "Gateway", status: "ok", primary: "192.168.1.1", detail: "RTT 2.1 ms" }, { label: "DNS", status: "ok", primary: "192.168.1.1", detail: "Resolved in 20 ms" },
          { label: "Internet", status: "ok", primary: "Reachable", detail: "0% loss" }, { label: "Roon Cloud", status: "ok", primary: "Connected", detail: "All services" }] },
        nethistory: { eth0: { from: iso(now - 86400 * 4), to: iso(now), samples: 5760, intervalS: 60, partialLossSamples: 2, errors: 8, drops: 120,
          outages: [{ start: iso(now - 86400 * 2), end: iso(now - 86400 * 2 + 1200), minutes: 20, linkDown: false }, { start: iso(now - 30000), end: iso(now - 28200), minutes: 30, linkDown: false }],
          outageMinutes: 50, rtt24h: { p50: 2.1, p95: 2.9, max: 6 }, strip24h: strip } } };
    },
    async capture(card) {
      await new Promise((r) => setTimeout(r, 1500));
      if (card === "RkIdeon") return { card, format: "S32_LE", rate: 96000, channels: 2, frames: 960000, kind: "pcm", toneLocked: true, bitPerfect: { checked: 959000, mismatches: 0, perfect: true }, glitches: [], silenceGaps: [], channelsOk: true, peakDbfs: -6.02 };
      if (card === "RkEverso") return { card, format: "S24_LE", rate: 384000, channels: 2, frames: 3840000, kind: "pcm", toneLocked: false, note: "Not the roocky tone (music playing): checked for gaps only.", silenceGaps: [{ atMs: 6120, ms: 41 }], peakDbfs: -0.4 };
      return { card, format: "DSD_U32_BE", rate: 352800, channels: 2, kind: "dsd", dsdRate: 11289600, frames: 3528000, silenceGaps: [], idleRuns: 0, note: "Native DSD256 stream (DSD_U32_BE). Integrity checked by idle-pattern gaps." };
    }
  };

  global.RoockyDemo = { DemoSession, DemoProbe };
})(window);
