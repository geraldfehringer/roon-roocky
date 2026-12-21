/* roocky — app controller: views, tests, scoring, report. */
{
  "use strict";
  const { RoonSession } = window.RoockyRoon;
  const { DemoSession, DemoProbe } = window.RoockyDemo;
  const { summarize, PROFILES, pcmMbps, dsdMbps, profilePeakMbps, makeWav, fmt } = window.Roocky;
  const { timeSeries, hist, Strata, css } = window.RoockyCharts;
  const $ = (id) => document.getElementById(id);
  const esc = fmt.esc;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------- state ----------------
  const S = {
    session: null, demo: false, probe: null, probeBase: null,
    results: { latency: null, soak: null, transport: null, network: {}, signal: {} },
    zoneProfile: loadJSON("roocky.zoneProfile", {}),
    activeProfile: loadJSON("roocky.activeProfile", null),
    soak: null, latRun: null
  };
  function loadJSON(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  try { const h = loadJSON("roocky.target", null); if (h) { $("host").value = h.host; $("port").value = h.port; } } catch (_) {}

  const strata = new Strata($("strata"));
  $("strataWin").addEventListener("change", () => { strata.windowMs = +$("strataWin").value * 60000; });
  const onLan = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(location.hostname) || location.protocol !== "https:" || !location.hostname.includes(".") || /\.(local|lan|home|internal|fritz\.box)$/i.test(location.hostname);
  $("hostedNote").hidden = onLan;

  // ---------------- views (hash routing) ----------------
  const views = ["overview", "latency", "soak", "transport", "bridges", "network", "signal", "report", "help"];
  function route() {
    const v = views.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
    views.forEach((n) => { $("v-" + n).hidden = n !== v; });
    document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + v));
    if (v === "report") renderReport();
    if (v === "bridges") renderBridges();
    if (v === "latency" && S.results.latency) drawLatency();
  }
  addEventListener("hashchange", route);

  // ---------------- log ----------------
  function log(level, text) {
    const li = document.createElement("li");
    li.className = level;
    li.innerHTML = `<time>${fmt.time(Date.now())}</time>${esc(text)}`;
    const ol = $("log");
    ol.prepend(li);
    while (ol.children.length > 300) ol.lastChild.remove();
  }

  // ---------------- connection ----------------
  function attach(session) {
    session.addEventListener("log", (e) => log(e.detail.level, e.detail.text));
    session.addEventListener("state", (e) => {
      const { phase, text } = e.detail;
      const pill = $("corePill");
      pill.className = "pill " + ({ ready: "ok", "awaiting-approval": "warn", connecting: "warn", closed: "bad", error: "bad" }[phase] || "");
      pill.textContent = phase === "ready" ? `${session.coreInfo?.display_name || "Core"} · ${session.coreInfo?.display_version || ""}` : text;
      $("approval").hidden = phase !== "awaiting-approval";
      $("connectBtn").textContent = phase === "ready" || phase === "awaiting-approval" ? "Disconnect" : "Connect";
      log(phase === "closed" ? "warn" : "info", text);
      if (phase === "closed" && S.soak) S.soak.coreDrops.push(Date.now());
    });
    session.addEventListener("zones", (e) => onZones(e.detail));
    session.addEventListener("seek", (e) => onSeek(e.detail));
    session.addEventListener("outputs", (e) => onOutputs(e.detail));
  }

  $("connectForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (S.session && (S.session.phase === "ready" || S.session.phase === "awaiting-approval" || S.session.phase === "connecting")) {
      S.session.disconnect(); S.session = null; return;
    }
    leaveDemo(false);
    const host = $("host").value.trim(), port = parseInt($("port").value, 10) || 9330;
    if (!host) { log("warn", "Enter your ROCK's IP address first (find it in your router's device list or in Roon › Settings › General)."); $("host").focus(); return; }
    saveJSON("roocky.target", { host, port });
    const s = new RoonSession();
    S.session = s; attach(s);
    try {
      const r = await s.connect(host, port);
      S.results.connect = { host, port, connectMs: r.connectMs, registryRtt: r.registryRtt, core: { name: r.core.display_name, version: r.core.display_version, id: r.core.core_id }, at: Date.now() };
      s.setStatus("Connected. No test running.");
    } catch (e) {
      log("error", e.message);
      s.setPhase("error", "Connection failed");
      log("info", `Check: is ${host} your ROCK, is port ${port} right (Roon 2.x uses 9330), and did Chrome ask to allow local network access?`);
    }
  });

  $("demoBtn").addEventListener("click", async () => {
    if (S.session) S.session.disconnect();
    S.demo = true; $("demoBanner").hidden = false;
    document.title = "roocky — demo data";
    const s = new DemoSession(); S.session = s; attach(s);
    S.probe = DemoProbe; setProbePill(true, "Probe: demo");
    const r = await s.connect();
    S.results.connect = { host: "demo", port: 0, connectMs: r.connectMs, registryRtt: r.registryRtt, core: { name: "ROCK (demo)", version: "demo" }, at: Date.now(), demo: true };
  });
  $("demoExit").addEventListener("click", () => leaveDemo(true));
  function leaveDemo(reset) {
    if (!S.demo) return;
    S.demo = false; $("demoBanner").hidden = true; document.title = "roocky — Roon ROCK tester";
    if (S.session) S.session.disconnect();
    S.session = null;
    S.results = { latency: null, soak: null, transport: null, network: {}, signal: {} };
    [...strata.lanes.keys()].forEach((k) => strata.remove(k));
    detectProbe();
    if (reset) { renderZones(); renderOverview(); $("corePill").textContent = "Not connected"; $("corePill").className = "pill"; }
  }

  // ---------------- zones, ticks, stall detection ----------------
  const zoneTrack = {}; // zone_id -> {lastSeek, lastAdvanceAt, lastState, lastTrack, lastTickAt}
  function onZones({ zones, change }) {
    const now = Date.now();
    for (const z of Object.values(zones)) {
      const tr = zoneTrack[z.zone_id] || (zoneTrack[z.zone_id] = { lastSeek: null, lastAdvanceAt: now, lastState: null, lastTrack: null, lastTickAt: null });
      strata.lane(z.zone_id, z.display_name);
      if (tr.lastState !== z.state) {
        if (z.state === "loading") strata.spanStart(z.zone_id, "loading", now);
        else if (z.state === "playing") { strata.spanEnd(z.zone_id, now); tr.lastAdvanceAt = now; }
        else strata.spanStart(z.zone_id, "idle", now);
        soakState(z, tr.lastState, now);
        tr.lastState = z.state;
      }
      const track = z.now_playing?.one_line?.line1 || null;
      if (track !== tr.lastTrack) { soakTrack(z, tr.lastTrack, track, now); tr.lastTrack = track; }
    }
    if (change && change.zones_removed) change.zones_removed.forEach((id) => { soakDropout(id, "zone removed"); strata.remove(id); delete zoneTrack[id]; });
    renderZones(); renderOverview(); fillZoneSelects();
  }
  function onSeek({ zone_id, seek_position }) {
    const now = Date.now();
    const tr = zoneTrack[zone_id]; if (!tr) return;
    strata.tick(zone_id, now);
    if (tr.lastSeek === null || seek_position !== tr.lastSeek) {
      if (tr.stalled) { strata.spanEnd(zone_id, now); soakStallEnd(zone_id, now); tr.stalled = false; }
      tr.lastAdvanceAt = now;
    }
    soakTick(zone_id, now, tr.lastTickAt);
    tr.lastTickAt = now; tr.lastSeek = seek_position;
    const t = S.transportWait; if (t && t.zone === zone_id && t.fn) t.fn(seek_position);
  }
  function onOutputs({ change }) {
    if (change && change.outputs_removed) change.outputs_removed.forEach((id) => { log("warn", `Output removed: ${id}`); if (S.soak) S.soak.outputDrops++; });
    if (change && change.outputs_added) change.outputs_added.forEach((o) => log("info", `Output added: ${o.display_name}`));
  }
  // stall watchdog
  setInterval(() => {
    if (!S.session) return;
    const now = Date.now(), thr = (parseFloat($("soakThr").value) || 3) * 1000;
    for (const z of Object.values(S.session.zones || {})) {
      const tr = zoneTrack[z.zone_id]; if (!tr) continue;
      if (z.state === "playing" && !tr.stalled && now - tr.lastAdvanceAt > thr) {
        tr.stalled = true;
        strata.spanStart(z.zone_id, "stall", tr.lastAdvanceAt);
        log("error", `Stall: ${z.display_name} has not advanced for ${(thr / 1000).toFixed(1)} s while playing`);
        soakStallStart(z.zone_id, tr.lastAdvanceAt);
      }
    }
  }, 500);

  function profileFor(z) {
    const pid = S.zoneProfile[z.zone_id];
    if (pid) return PROFILES.find((p) => p.id === pid);
    return PROFILES.find((p) => p.match.test(z.display_name) || new RegExp("roocky-" + p.id, "i").test(z.display_name));
  }
  function stateTag(s) { return `<span class="tag ${s === "playing" ? "ok" : s === "loading" ? "warn" : ""}">${esc(s)}</span>`; }
  function renderZones() {
    const zs = S.session ? S.session.zoneList() : [];
    const tb = $("zoneTable").tBodies[0];
    if (!zs.length) { tb.innerHTML = `<tr><td colspan="5" class="muted">${S.session ? "No zones yet. Enable a bridge in Roon › Settings › Audio." : "Connect to your Core or open the demo."}</td></tr>`; return; }
    tb.innerHTML = zs.map((z) => {
      const vol = z.outputs?.map((o) => (o.volume ? `${o.volume.value ?? "?"} (${o.volume.type})` : "fixed")).join(", ");
      const p = profileFor(z);
      return `<tr><td>${esc(z.display_name)}</td><td>${stateTag(z.state)}</td><td>${esc(z.now_playing?.one_line?.line1 || "–")}</td><td class="num">${esc(vol)}</td><td>${p ? `<span class="tag" style="color:${p.colour}">${esc(p.short)}</span>` : '<span class="muted">–</span>'}</td></tr>`;
    }).join("");
  }
  function fillZoneSelects() {
    const zs = S.session ? S.session.zoneList() : [];
    for (const id of ["trZone", "sigZone"]) {
      const sel = $(id), cur = sel.value;
      sel.innerHTML = zs.map((z) => `<option value="${esc(z.zone_id)}">${esc(z.display_name)}${z.state === "playing" ? " (playing)" : ""}</option>`).join("") || "<option value=''>No zones</option>";
      if (zs.some((z) => z.zone_id === cur)) sel.value = cur;
      else { const p = zs.find((z) => z.state === "playing"); if (p) sel.value = p.zone_id; }
    }
    // soak chips (keep ticks)
    const box = $("soakZones");
    const checked = new Set([...box.querySelectorAll("input:checked")].map((i) => i.value));
    const fresh = !box.children.length;
    box.innerHTML = zs.map((z) => `<label><input type="checkbox" value="${esc(z.zone_id)}" ${fresh || checked.has(z.zone_id) ? "checked" : ""}> ${esc(z.display_name)}</label>`).join("");
  }

  // ---------------- overview + score ----------------
  function scoreParts() {
    const r = S.results, parts = [];
    const clamp = (x) => Math.max(0, Math.min(100, x));
    if (r.latency && r.latency.stats.n) {
      const p95 = r.latency.stats.p95, loss = r.latency.timeouts / (r.latency.stats.n + r.latency.timeouts);
      parts.push({ name: "Control latency", w: 20, v: clamp(100 - Math.max(0, p95 - 10) * 0.6 - loss * 400), note: `p95 ${fmt.ms(p95)}` });
    }
    if (r.soak && r.soak.minutes > 0.5) {
      const z = Object.values(r.soak.zones);
      const hours = Math.max(r.soak.minutes / 60, 1); // short soaks count events as-is, long ones per hour
      const stalls = z.reduce((a, b) => a + b.stalls.length, 0), rebuf = z.reduce((a, b) => a + b.rebuffers, 0), drops = z.reduce((a, b) => a + b.dropouts, 0) + r.soak.outputDrops + r.soak.coreDrops.length;
      parts.push({ name: "Stream stability", w: 40, v: clamp(100 - (stalls / hours) * 20 - (rebuf / hours) * 8 - drops * 30), note: `${stalls} stalls, ${rebuf} rebuffers, ${drops} dropouts in ${fmt.dur(r.soak.minutes * 60)}` });
    }
    if (r.transport && r.transport.sound.n) {
      const p50 = r.transport.sound.p50;
      parts.push({ name: "Transport response", w: 15, v: clamp(100 - Math.max(0, p50 - 800) / 30), note: `time to sound p50 ${fmt.ms(p50)}` });
    }
    const caps = Object.values(r.signal || {});
    if (caps.length) {
      let v = 100; const notes = [];
      for (const c of caps) {
        if (c.bitPerfect && !c.bitPerfect.perfect) v -= 40;
        v -= (c.glitches?.length || 0) * 15 + (c.silenceGaps?.length || 0) * 15;
        notes.push(`${c.card}: ${c.bitPerfect ? (c.bitPerfect.perfect ? "bit-perfect" : "NOT bit-perfect") : c.kind}${c.silenceGaps?.length ? `, ${c.silenceGaps.length} gaps` : ""}`);
      }
      parts.push({ name: "Signal integrity", w: 15, v: clamp(v), note: notes.join("; ") });
    }
    const nw = r.network || {};
    if (nw.discovery || nw.ping) {
      let v = 100; const notes = [];
      if (nw.discovery) { if (!nw.discovery.multicast.length) { v -= 35; notes.push("multicast discovery failed"); } else notes.push("multicast discovery OK"); }
      if (nw.ping) { v -= nw.ping.loss * 300 + Math.max(0, (nw.ping.stats.p95 || 0) - 2) * 4; notes.push(`ping p95 ${fmt.ms(nw.ping.stats.p95)}, loss ${(nw.ping.loss * 100).toFixed(1)} %`); }
      parts.push({ name: "Network path", w: 10, v: clamp(v), note: notes.join("; ") });
    }
    return parts;
  }
  function totalScore(parts) {
    const w = parts.reduce((a, p) => a + p.w, 0);
    return w ? Math.round(parts.reduce((a, p) => a + p.v * p.w, 0) / w) : null;
  }
  function renderOverview() {
    const parts = scoreParts(), sc = totalScore(parts);
    $("ovScore").textContent = sc ?? "–";
    $("ovScoreNote").textContent = sc === null ? "Run tests to build a score" : `${parts.length < 3 ? "Provisional: " : ""}${parts.length} of 5 areas tested${S.demo ? " · demo data" : ""}`;
    const l = S.results.latency;
    $("ovRtt").textContent = l ? fmt.ms(l.stats.p95) : "–";
    const so = S.results.soak;
    if (so) {
      const z = Object.values(so.zones);
      $("ovStalls").textContent = `${z.reduce((a, b) => a + b.stalls.length, 0)} / ${z.reduce((a, b) => a + b.rebuffers, 0)}`;
      $("ovStallsNote").textContent = `over ${fmt.dur(so.minutes * 60)} of soak`;
    }
    const zs = S.session ? S.session.zoneList() : [];
    $("ovZones").textContent = zs.length ? `${zs.filter((z) => z.state === "playing").length} / ${zs.length}` : "–";
  }
  setInterval(renderOverview, 2000);

  // ---------------- latency test ----------------
  $("latRun").addEventListener("click", async () => {
    if (!ready()) return;
    const n = +$("latCount").value || 300, iv = +$("latInt").value || 100;
    const run = { samples: [], timeouts: 0, stopped: false, startedAt: Date.now(), interval: iv };
    S.latRun = run; $("latRun").disabled = true; $("latStop").disabled = false;
    S.session.setStatus(`Latency test running (${n} requests)`);
    let last = 0;
    for (let i = 0; i < n && !run.stopped; i++) {
      const t0 = performance.now();
      try { run.samples.push({ i, rtt: await S.session.ping(), at: Date.now() }); } catch (e) { run.timeouts++; }
      const spent = performance.now() - t0;
      if (performance.now() - last > 250 || i === n - 1) { last = performance.now(); S.results.latency = finishLat(run); drawLatency(); }
      await sleep(Math.max(0, iv - spent));
    }
    S.results.latency = finishLat(run); drawLatency();
    $("latRun").disabled = false; $("latStop").disabled = true;
    S.session.setStatus(`Latency p95 ${fmt.ms(S.results.latency.stats.p95)}`);
    log("info", `Latency test done: p50 ${fmt.ms(S.results.latency.stats.p50)}, p95 ${fmt.ms(S.results.latency.stats.p95)}, ${run.timeouts} timeouts`);
  });
  $("latStop").addEventListener("click", () => { if (S.latRun) S.latRun.stopped = true; });
  function finishLat(run) { return { samples: run.samples, timeouts: run.timeouts, interval: run.interval, startedAt: run.startedAt, stats: summarize(run.samples.map((s) => s.rtt)) }; }
  function drawLatency() {
    const l = S.results.latency; if (!l) return;
    const st = l.stats;
    $("latP50").textContent = fmt.ms(st.p50); $("latP95").textContent = fmt.ms(st.p95);
    $("latP99").textContent = `${fmt.ms(st.p99)} / ${fmt.ms(st.max)}`; $("latJit").textContent = fmt.ms(st.jitter);
    $("latLoss").textContent = String(l.timeouts);
    timeSeries($("latChart"), [{ values: l.samples.map((s) => ({ x: s.i, y: s.rtt })), colour: css("--accent"), line: true }], { ymax: Math.max(st.p99 * 1.3, 5), xlabel: "request #", ylabel: "ms" });
    hist($("latHist"), l.samples.map((s) => s.rtt), { label: "distribution" });
  }

  // ---------------- soak ----------------
  function zoneSoak(z) {
    if (!S.soak || !S.soak.zones[z]) return null;
    return S.soak.zones[z];
  }
  function soakTick(zid, now, lastTick) {
    const zs = zoneSoak(zid); if (!zs) return;
    zs.ticks++;
    if (lastTick && now - lastTick < 2500) zs.intervals.push(now - lastTick);
    zs.playedMs += lastTick ? Math.min(now - lastTick, 1500) : 0;
  }
  function soakState(z, prev, now) {
    const zs = zoneSoak(z.zone_id); if (!zs) return;
    if (z.state === "loading" && prev === "playing") {
      const np = z.now_playing;
      // loading in the middle of a track (not near its end) = rebuffer
      if (np && np.length && np.seek_position > 2 && np.seek_position < np.length - 3) { zs.rebuffers++; log("warn", `Rebuffer: ${z.display_name} went to loading mid-track at ${np.seek_position}s`); }
      zs.loadingSince = now;
    }
    if (prev === "loading" && zs.loadingSince) { zs.loadingMs.push(now - zs.loadingSince); zs.loadingSince = null; }
  }
  function soakTrack(z, prev, next, now) {
    const zs = zoneSoak(z.zone_id); if (!zs || prev === null) return;
    const tr = zoneTrack[z.zone_id];
    zs.trackChanges.push({ at: now, from: prev, to: next, gapMs: tr && tr.lastTickAt ? now - tr.lastTickAt : null });
  }
  function soakStallStart(zid, t) { const zs = zoneSoak(zid); if (zs) zs.stalls.push({ start: t, end: null }); }
  function soakStallEnd(zid, t) { const zs = zoneSoak(zid); if (zs) { const s = zs.stalls[zs.stalls.length - 1]; if (s && !s.end) { s.end = t; log("warn", `Stall ended after ${((t - s.start) / 1000).toFixed(1)} s`); } } }
  function soakDropout(zid, why) { const zs = zoneSoak(zid); if (zs) { zs.dropouts++; log("error", `Dropout: ${zs.name}: ${why}`); } }

  $("soakRun").addEventListener("click", () => {
    if (!ready()) return;
    const ids = [...$("soakZones").querySelectorAll("input:checked")].map((i) => i.value);
    if (!ids.length) { log("warn", "Pick at least one zone for the soak"); return; }
    const mins = +$("soakDur").value;
    const zones = {};
    ids.forEach((id) => { const z = S.session.zones[id]; zones[id] = { name: z?.display_name || id, ticks: 0, intervals: [], playedMs: 0, stalls: [], rebuffers: 0, loadingMs: [], trackChanges: [], dropouts: 0 }; });
    S.soak = { startedAt: Date.now(), plannedMin: mins, zones, outputDrops: 0, coreDrops: [], pingSamples: [] };
    $("soakRun").disabled = true; $("soakStop").disabled = false;
    log("info", `Soak started on ${ids.length} zone(s)${mins ? ` for ${mins} min` : ""}`);
    S.soak.timer = setInterval(soakUpdate, 1000);
    S.soak.pinger = setInterval(async () => { try { S.soak && S.soak.pingSamples.push(await S.session.ping()); } catch (_) {} }, 5000);
  });
  $("soakStop").addEventListener("click", () => soakFinish("stopped"));
  function soakUpdate() {
    const so = S.soak; if (!so) return;
    const el = (Date.now() - so.startedAt) / 1000;
    $("soakClock").textContent = fmt.dur(el) + (so.plannedMin ? ` / ${fmt.dur(so.plannedMin * 60)}` : "");
    S.results.soak = soakSummary();
    renderSoak();
    const st = Object.values(so.zones).reduce((a, b) => a + b.stalls.length, 0);
    if (Math.round(el) % 10 === 0) S.session.setStatus(`Soak ${fmt.dur(el)}: ${st} stalls`, st > 0);
    if (so.plannedMin && el >= so.plannedMin * 60) soakFinish("completed");
  }
  function soakFinish(how) {
    const so = S.soak; if (!so) return;
    clearInterval(so.timer); clearInterval(so.pinger);
    S.results.soak = soakSummary();
    S.soak = null;
    $("soakRun").disabled = false; $("soakStop").disabled = true;
    renderSoak();
    log("info", `Soak ${how}`);
    S.session && S.session.setStatus(`Soak ${how}`);
  }
  function soakSummary() {
    const so = S.soak;
    const out = { startedAt: so.startedAt, minutes: (Date.now() - so.startedAt) / 60000, zones: {}, outputDrops: so.outputDrops, coreDrops: so.coreDrops, controlPing: summarize(so.pingSamples) };
    for (const [id, z] of Object.entries(so.zones)) out.zones[id] = Object.assign({}, z, { tickStats: summarize(z.intervals), loadStats: summarize(z.loadingMs) });
    return out;
  }
  function verdict(z) {
    if (z.dropouts) return '<span class="tag bad">dropout</span>';
    if (z.stalls.length) return '<span class="tag bad">stalls</span>';
    if (z.rebuffers) return '<span class="tag warn">rebuffers</span>';
    if (z.ticks < 5) return '<span class="tag">not playing</span>';
    if (z.tickStats.sd > 150) return '<span class="tag warn">uneven updates</span>';
    return '<span class="tag ok">stable</span>';
  }
  function renderSoak() {
    const r = S.results.soak; if (!r) return;
    $("soakTable").tBodies[0].innerHTML = Object.values(r.zones).map((z) => {
      const gaps = z.trackChanges.map((t) => t.gapMs).filter((x) => x != null);
      const g = summarize(gaps);
      return `<tr><td>${esc(z.name)}</td><td class="num">${fmt.dur(z.playedMs / 1000)}</td><td class="num">${z.ticks}</td><td class="num">${z.tickStats.n ? `±${fmt.ms(z.tickStats.sd)}` : "–"}</td><td class="num">${z.stalls.length}</td><td class="num">${z.rebuffers}</td><td class="num">${z.trackChanges.length}${g.n ? ` (${fmt.ms(g.mean)})` : ""}</td><td class="num">${z.dropouts}</td><td>${verdict(z)}</td></tr>`;
    }).join("");
  }

  // ---------------- transport ----------------
  function waitFor(pred, timeout) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const iv = setInterval(() => { const v = pred(); if (v) { clearInterval(iv); resolve(performance.now() - t0); } else if (performance.now() - t0 > timeout) { clearInterval(iv); resolve(null); } }, 10);
    });
  }
  $("trStop").addEventListener("click", () => { if (S.trRun) { S.trRun.stopped = true; $("trMsg").textContent = "Stopping after the current step…"; } });
  $("trRun").addEventListener("click", async () => {
    if (!ready() || S.trRun) return;
    const zid = $("trZone").value, z = () => S.session && S.session.zones[zid];
    if (!z()) return;
    $("trMsg").textContent = "";
    if (z().state !== "playing") { $("trMsg").textContent = `${z().display_name} isn't playing. Start music on it in Roon, then run the test.`; return; }
    const cycles = +$("trCycles").value || 5, doSeek = $("trSeek").checked;
    const run = { stopped: false }; S.trRun = run;
    const halt = () => run.stopped || !S.session || S.session !== session;
    const session = S.session;
    const rows = []; $("trRun").disabled = true; $("trStop").disabled = false;
    session.setStatus(`Transport test on ${z().display_name}`);
    const tb = $("trTable").tBodies[0]; tb.innerHTML = "";
    let error = null;
    try {
      for (let i = 1; i <= cycles && !halt(); i++) {
        const row = { i };
        let t = performance.now(); await session.control(zid, "pause"); row.pauseAck = performance.now() - t;
        row.paused = await waitFor(() => halt() || (z() && z().state === "paused"), 5000); row.paused = row.paused != null ? row.paused + row.pauseAck : null;
        await sleep(1200);
        // always resume, even when stopping, so the zone is never left paused
        const seek0 = zoneTrack[zid]?.lastSeek;
        const tPlay = performance.now(); await session.control(zid, "play"); row.playAck = performance.now() - tPlay;
        if (halt()) break;
        // both waits measure from the Play command
        const pPlaying = waitFor(() => halt() || (z() && z().state === "playing"), 8000).then((v) => (v == null ? null : performance.now() - tPlay));
        const pSound = waitFor(() => halt() || (zoneTrack[zid] && zoneTrack[zid].lastSeek !== seek0 && z() && z().state === "playing"), 10000).then((v) => (v == null ? null : performance.now() - tPlay));
        [row.playing, row.sound] = await Promise.all([pPlaying, pSound]);
        if (halt()) break;
        if (doSeek) {
          await sleep(1500);
          if (halt()) break;
          const before = zoneTrack[zid]?.lastSeek ?? 0;
          // jump back 20 s if we can, else forward, so we never run off the end of the track
          const target = before > 25 ? before - 20 : before + 20;
          t = performance.now(); await session.seek(zid, "absolute", target);
          // settled = position reported near the target and then advancing again
          let landed = null;
          row.seek = await waitFor(() => { if (halt()) return true; const s = zoneTrack[zid]?.lastSeek; if (s == null) return false; if (landed == null && Math.abs(s - target) <= 2) landed = s; return landed != null && s > landed; }, 10000);
          if (halt()) break;
        }
        rows.push(row);
        tb.insertAdjacentHTML("beforeend", `<tr><td>${i}</td><td class="num">${fmt.ms(row.pauseAck)}</td><td class="num">${fmt.ms(row.paused)}</td><td class="num">${fmt.ms(row.playAck)}</td><td class="num">${fmt.ms(row.playing)}</td><td class="num">${fmt.ms(row.sound)}</td><td class="num">${doSeek ? fmt.ms(row.seek) : "–"}</td></tr>`);
        for (let w = 0; w < 20 && !halt(); w++) await sleep(100);
      }
    } catch (e) {
      error = e;
      // best effort: never leave the zone paused because of roocky
      try { if (S.session === session && z() && z().state === "paused") await session.control(zid, "play"); } catch (_) {}
    } finally {
      S.trRun = null; $("trRun").disabled = false; $("trStop").disabled = true;
    }
    if (error) { $("trMsg").textContent = `Transport test ended: ${error.message}. The Core may not be answering.`; return; }
    if (run.stopped) $("trMsg").textContent = `Stopped after ${rows.length} of ${cycles} cycles.`;
    if (!rows.length) return;
    const r = { zone: z()?.display_name, rows, stopped: run.stopped, pause: summarize(rows.map((r) => r.pauseAck)), play: summarize(rows.map((r) => r.playAck)), sound: summarize(rows.map((r) => r.sound)), seek: summarize(rows.map((r) => r.seek)) };
    S.results.transport = r;
    $("trPause").textContent = fmt.ms(r.pause.p50); $("trPlay").textContent = fmt.ms(r.play.p50);
    $("trSound").textContent = fmt.ms(r.sound.p50); $("trSeekV").textContent = fmt.ms(r.seek.p50);
    if (S.session === session) session.setStatus(`Transport: time to sound p50 ${fmt.ms(r.sound.p50)}`);
  });

  // ---------------- bridges ----------------
  function renderBridges() {
    const zs = S.session ? S.session.zoneList() : [];
    if (!PROFILES.some((p) => p.id === S.activeProfile)) S.activeProfile = PROFILES[0].id;
    $("activeProfile").innerHTML = PROFILES.map((p) => `<option value="${p.id}" ${p.id === S.activeProfile ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    $("profileCards").innerHTML = PROFILES.filter((p) => p.id === S.activeProfile).map((p) => {
      const mapped = zs.filter((z) => profileFor(z) === p);
      const opts = `<option value="">Auto-match by name</option>` + zs.map((z) => `<option value="${esc(z.zone_id)}" ${S.zoneProfile[z.zone_id] === p.id ? "selected" : ""}>${esc(z.display_name)}</option>`).join("");
      return `<div class="profile">
        <h4><span class="sw" style="background:${p.colour}"></span>${esc(p.name)}</h4>
        <div class="muted small">${esc(p.role)}</div>
        <dl><dt>PCM max</dt><dd>${fmt.rate(p.pcmMax)} / ${p.pcmBits}-bit</dd><dt>DSD</dt><dd>${esc(p.dsd)}</dd><dt>Channels</dt><dd>${p.channels}${p.channelsMax ? ` (up to ${p.channelsMax})` : ""}</dd><dt>Network</dt><dd>${esc(p.transport)}</dd></dl>
        <div><span class="muted small">Peak stream</span><div class="peak">${fmt.mbps(profilePeakMbps(p))}</div></div>
        <p class="small">${esc(p.notes)} <a href="${esc(p.source)}" target="_blank" rel="noopener">Source</a></p>
        <div class="small"><b>Set in Roon › Device Setup</b><ul>${p.roonSetup.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
        <label class="small">Zone <select data-prof="${p.id}">${opts}</select></label>
        <div class="small">${mapped.length ? "Matched: " + mapped.map((z) => `<b>${esc(z.display_name)}</b> ${stateTag(z.state)}`).join(", ") : '<span class="muted">No zone matched yet</span>'}</div>
      </div>`;
    }).join("");
    $("profileCards").querySelectorAll("select[data-prof]").forEach((sel) => sel.addEventListener("change", () => {
      const pid = sel.dataset.prof;
      for (const k of Object.keys(S.zoneProfile)) if (S.zoneProfile[k] === pid) delete S.zoneProfile[k];
      if (sel.value) S.zoneProfile[sel.value] = pid;
      saveJSON("roocky.zoneProfile", S.zoneProfile); renderBridges(); renderZones();
    }));
    renderBudget();
  }
  function renderBudget() {
    const link = +$("bwLink").value;
    const rows = PROFILES.map((p) => ({ label: `${p.short} peak`, v: profilePeakMbps(p), c: p.colour }));
    const common = [
      { label: "CD 44.1/16", v: pcmMbps(44100, 16, 2), c: "#888" },
      { label: "Hi-res 192/24", v: pcmMbps(192000, 24, 2), c: "#888" },
      { label: "DSD256", v: dsdMbps(11289600, 2), c: "#888" }
    ];
    const total = rows.reduce((a, r) => a + r.v, 0);
    const all = [...common, ...rows, { label: "All four at peak", v: total, c: css("--accent") }];
    $("bwBars").innerHTML = all.map((r) => {
      const pct = (r.v / link) * 100;
      return `<div class="bar"><span>${esc(r.label)}</span><span class="track"><span class="fill" style="width:${Math.min(100, pct)}%;background:${pct > 70 ? css("--bad") : r.c}"></span></span><span class="val">${fmt.mbps(r.v)} · ${pct < 1 ? pct.toFixed(1) : Math.round(pct)} %</span></div>`;
    }).join("");
  }
  $("bwLink").addEventListener("change", renderBudget);
  $("activeProfile").addEventListener("change", (e) => { S.activeProfile = e.target.value; saveJSON("roocky.activeProfile", S.activeProfile); renderBridges(); });

  // ---------------- probe ----------------
  function setProbePill(ok, text) { const p = $("probePill"); p.className = "pill " + (ok ? "ok" : ""); p.textContent = text; $("probeMissing").hidden = ok; }
  async function detectProbe() {
    // the probe API only answers the page it serves itself (same origin)
    const bases = location.protocol.startsWith("http") ? [location.origin] : [];
    for (const b of bases) {
      try {
        const ctl = new AbortController(); setTimeout(() => ctl.abort(), 1500);
        const r = await fetch(b + "/api/health", { signal: ctl.signal });
        if (S.demo) return;   // the demo keeps its own fake probe
        if (r.ok) { const j = await r.json(); if (j.roocky) { S.probeBase = b; S.probe = realProbe(b); setProbePill(true, `Probe ${j.version}`); return; } }
      } catch (_) {}
    }
    if (S.demo) return;
    S.probe = null; setProbePill(false, "Probe: not running");
  }
  function realProbe(base) {
    const guard = () => { if (S.demo) throw new Error("Demo mode: roocky sends nothing to your network."); };
    const post = async (path, body) => {
      guard();
      const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); return j;
    };
    return {
      discover: (host) => post("/api/discover", { host, timeoutMs: 3000 }),
      ports: (host) => post("/api/ports", { host }),
      ping: (host) => post("/api/ping", { host, count: 100, intervalMs: 200 }),
      tcp: (host, port) => post("/api/tcprtt", { host, port, count: 100, intervalMs: 100 }),
      alsa: async () => { guard(); const r = await fetch(base + "/api/alsa"); return r.json(); },
      capture: (card, seconds) => post("/api/capture", { card, seconds }),
      rockos: (host) => post("/api/rockos", { host })
    };
  }
  function needProbe() { if (!S.probe) { log("warn", "This test needs the roocky probe (Docker). See Setup."); location.hash = "#network"; return false; } return true; }
  const host = () => (S.demo ? "192.168.1.50" : $("host").value.trim());

  $("nwDiscover").addEventListener("click", async () => {
    if (!needProbe()) return;
    $("nwDiscOut").textContent = "Asking for Roon Cores on UDP 9003 (multicast 239.255.90.90, broadcast and unicast)…";
    try {
      const d = await S.probe.discover(host());
      S.results.network.discovery = d;
      const line = (k, arr) => `${k.padEnd(10)} ${arr.length ? arr.map((c) => `${c.name || "?"} @ ${c.ip} (API port ${c.http_port || "?"}${c.display_version ? ", " + c.display_version : ""})`).join("; ") : "no answer"}`;
      $("nwDiscOut").textContent = [line("Multicast", d.multicast), line("Broadcast", d.broadcast), line("Unicast", d.unicast),
        "", d.multicast.length ? "Multicast discovery works: Roon remotes and bridges can find the Core." :
          d.unicast.length ? "The Core answers directly but not over multicast. Check IGMP snooping, Wi-Fi multicast settings or VLANs on the router/switch: bridges may disappear." :
          "No discovery answers. Is the probe on the same network as the ROCK, and is it running with host networking?"].join("\n");
      const api = (d.multicast[0] || d.unicast[0] || {}).http_port;
      if (api && String(api) !== $("port").value && !S.demo) log("info", `The Core reports its API on port ${api}. roocky will use it next time you connect.`), ($("port").value = api);
    } catch (e) { $("nwDiscOut").textContent = "Error: " + e.message; }
  });
  $("nwPorts").addEventListener("click", async () => {
    if (!needProbe()) return;
    $("nwPortsOut").textContent = "Scanning…";
    try {
      const r = await S.probe.ports(host());
      S.results.network.ports = r;
      const known = { 22: "SSH", 80: "ROCK web UI", 139: "SMB (NetBIOS)", 445: "SMB share", 9003: "discovery (UDP)", 9100: "legacy Roon", 9150: "Roon", 9200: "Roon", 9330: "Extension API / remotes", 9331: "Roon", 9332: "Roon", 55000: "Roon ARC" };
      $("nwPortsOut").innerHTML = r.results.filter((p) => p.open || known[p.port]).map((p) => `${String(p.port).padEnd(6)} ${p.open ? '<b style="color:var(--ok)">open  </b>' : '<span class="muted">closed</span>'} ${p.ms != null ? fmt.ms(p.ms).padStart(9) : "".padStart(9)}  ${esc(known[p.port] || "")}`).join("\n") +
        `\n\n${r.results.filter((p) => p.open).length} open of ${r.results.length} checked.`;
    } catch (e) { $("nwPortsOut").textContent = "Error: " + e.message; }
  });
  $("nwPing").addEventListener("click", async () => {
    if (!needProbe()) return;
    $("nwPingV").textContent = "…";
    try {
      const r = await S.probe.ping(host());
      const ok = r.samples.filter((x) => x != null);
      const st = summarize(ok);
      S.results.network.ping = { stats: st, loss: 1 - ok.length / r.samples.length, samples: r.samples };
      $("nwPingV").textContent = `${fmt.ms(st.p50)} / ${fmt.ms(st.p95)}`; $("nwPingS").textContent = `max ${fmt.ms(st.max)}, jitter ${fmt.ms(st.jitter)}`;
      $("nwLoss").textContent = `${((1 - ok.length / r.samples.length) * 100).toFixed(1)} %`;
      drawNw();
    } catch (e) { $("nwPingV").textContent = "error"; log("error", e.message); }
  });
  $("nwTcp").addEventListener("click", async () => {
    if (!needProbe()) return;
    $("nwTcpV").textContent = "…";
    try {
      const r = await S.probe.tcp(host(), +$("port").value || 9330);
      const st = summarize(r.samples.filter((x) => x != null));
      S.results.network.tcp = { stats: st, samples: r.samples };
      $("nwTcpV").textContent = `${fmt.ms(st.p50)} / ${fmt.ms(st.p95)}`; $("nwTcpS").textContent = `to port ${+$("port").value || 9330}, max ${fmt.ms(st.max)}`;
      drawNw();
    } catch (e) { $("nwTcpV").textContent = "error"; log("error", e.message); }
  });
  function drawNw() {
    const n = S.results.network, series = [];
    if (n.ping) series.push({ values: n.ping.samples.map((y, x) => ({ x, y })).filter((p) => p.y != null), colour: css("--ok") });
    if (n.tcp) series.push({ values: n.tcp.samples.map((y, x) => ({ x, y })).filter((p) => p.y != null), colour: css("--accent") });
    timeSeries($("nwChart"), series, { xlabel: "sample # · green ICMP · orange TCP connect", ylabel: "ms" });
  }

  // ---------------- ROCK OS health (read-only) ----------------
  const dur = (sec) => { if (sec == null) return "–"; const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`; };
  const localTime = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  $("rkRead").addEventListener("click", async () => {
    if (!needProbe()) return;
    const h = host();
    if (!h) { log("warn", "Enter your ROCK's IP address first."); return; }
    $("rkInfo").textContent = "Reading…"; $("rkRead").disabled = true;
    try {
      const r = await S.probe.rockos(h);
      S.results.rockos = r;
      renderRockOS(r);
      const failed = Object.keys(r.errors || {});
      $("rkInfo").textContent = `Read ${localTime(r.readAt)}${failed.length ? ` · not available: ${failed.join(", ")}` : ""}`;
    } catch (e) { $("rkInfo").textContent = "Error: " + e.message; }
    finally { $("rkRead").disabled = false; }
  });
  function renderRockOS(r) {
    const sy = r.system || {};
    $("rkVer").textContent = (sy.osVersion || "–").split(" ")[0] + " / " + (sy.roonVersion || "–").split(" ")[0];
    $("rkVerS").textContent = [sy.model, sy.roonRunning === false ? "Roon NOT running" : null, sy.installDamaged ? "install damaged" : null, sy.storageUnmounted ? "storage unmounted" : null].filter(Boolean).join(" · ");
    $("rkUp").textContent = dur(sy.uptimeS); $("rkUpS").textContent = sy.roonUptimeS != null ? `Roon ${dur(sy.roonUptimeS)}` : "";
    $("rkTemp").textContent = r.temp ? `${r.temp.celsius.toFixed(0)} °C` : "–";
    $("rkTempS").textContent = r.temp ? `${Math.round(r.temp.mhz)} of ${Math.round(r.temp.maxMhz)} MHz` : "";
    const st = sy.internalStorage;
    $("rkDisk").textContent = sy.data?.usedKiB != null ? `${(sy.data.usedKiB / 1048576).toFixed(1)} GB` : "–";
    $("rkDiskS").textContent = [st ? `${st.info}${st.mounted ? "" : " (not mounted)"}` : null, sy.boot ? `boot ${(sy.boot.usedBytes / 1e9).toFixed(1)} of ${(sy.boot.sizeBytes / 1e9).toFixed(1)} GB` : null, sy.usbDrives ? `${sy.usbDrives} USB` : null].filter(Boolean).join(" · ");
    const nd = r.netdiag;
    $("rkDiag").innerHTML = nd ? `<b>${esc(nd.verdict?.title || "–")}</b>\n` + nd.stages.map((s) => `<span class="tag ${s.status === "ok" ? "ok" : s.status === "warn" ? "warn" : "bad"}">${esc(s.status)}</span> ${esc(s.label.padEnd(11))} ${esc(s.primary || "")}  <span class="muted">${esc(s.detail || "")}</span>`).join("\n") : "Not available.";
    const [ifname, nh] = Object.entries(r.nethistory || {})[0] || [];
    if (!nh) { $("rkOut").textContent = "–"; $("rkWin").textContent = "No network history."; timeSeries($("rkStrip"), [], { empty: "No network history" }); return; }
    $("rkOut").textContent = String(nh.outages.length); $("rkOut").style.color = nh.outages.length ? css("--bad") : "";
    $("rkOutS").textContent = `${nh.outageMinutes} min in total since ${localTime(nh.from)} · ${ifname}`;
    $("rkWin").innerHTML = nh.outages.length ? nh.outages.slice().reverse().map((o) => `${esc(localTime(o.start))} → ${esc(localTime(o.end))}  <b>${o.minutes} min</b>${o.linkDown ? ' <span class="tag bad">link down</span>' : ' <span class="muted">link up, no traffic</span>'}`).join("\n") +
      `\n\n${nh.partialLossSamples} minutes with partial loss · ${nh.errors} errors · ${nh.drops} drops` : "No outages recorded. Every gateway ping answered.";
    const t0 = nh.strip24h.length ? nh.strip24h[0][0] : 0;
    const marks = nh.strip24h.filter((x) => x[2] >= 1).map((x) => ({ x: (x[0] - t0) / 3600, colour: css("--bad") }));
    timeSeries($("rkStrip"), [{ values: nh.strip24h.filter((x) => x[1] != null).map((x) => ({ x: (x[0] - t0) / 3600, y: x[1] })), colour: css("--ok") }], { xlabel: `hours since ${nh.strip24h.length ? localTime(new Date(t0 * 1000).toISOString()) : "–"} · red = ROCK could not reach its gateway`, ylabel: "ms", marks });
  }

  // ---------------- signal lab ----------------
  $("sigMake").addEventListener("click", () => {
    const fs = +$("sigRate").value, secs = +$("sigLen").value;
    $("sigInfo").textContent = "Generating…";
    setTimeout(() => {
      const w = makeWav(fs, secs);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(w.blob); a.download = w.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      $("sigInfo").textContent = `${w.name} · ${(w.bytes / 1e6).toFixed(1)} MB · Roon title "${w.title}"`;
    }, 30);
  });
  $("sigPlay").addEventListener("click", async () => {
    if (!ready()) return;
    const fs = +$("sigRate").value;
    $("sigPlayOut").textContent = "Searching your library…";
    try {
      const r = await S.session.playSearch($("sigZone").value, `roocky tone ${fs / 1000} kHz`);
      $("sigPlayOut").textContent = `Playing "${r.title}"`;
    } catch (e) { $("sigPlayOut").textContent = e.message + " You can also start it by hand in Roon."; }
  });
  $("sigScan").addEventListener("click", async () => {
    if (!needProbe()) return;
    try {
      const r = await S.probe.alsa();
      if (!r.cards || !r.cards.length) { $("labCards").innerHTML = `<p class="notice">No loopback cards found on the probe host. Run <code>sudo ./bridge-lab/setup-loopback.sh</code> on the Linux host, then start the lab.</p>`; return; }
      $("labCards").innerHTML = r.cards.map((c) => {
        const pb = c.playback || {};
        const live = pb.state && pb.state !== "closed";
        return `<div class="profile"><h4>${esc(c.id)}</h4>
          <dl><dt>Stream</dt><dd>${live ? `${esc(pb.format)} · ${fmt.rate(pb.rate)} · ${pb.channels} ch` : "idle"}</dd><dt>State</dt><dd>${esc(pb.state || "closed")}</dd></dl>
          <button class="primary" data-cap="${esc(c.id)}" ${live ? "" : "disabled"}>Capture and analyse</button>
          <div class="out small" id="cap-${esc(c.id)}">${live ? "Ready." : "Play something on this lab bridge first."}</div></div>`;
      }).join("");
      $("labCards").querySelectorAll("button[data-cap]").forEach((b) => b.addEventListener("click", () => capture(b.dataset.cap)));
    } catch (e) { $("labCards").innerHTML = `<p class="notice">${esc(e.message)}</p>`; }
  });
  async function capture(card) {
    const out = $("cap-" + card); const secs = +$("sigSecs").value;
    out.textContent = `Recording ${secs} s from ${card}…`;
    try {
      const r = await S.probe.capture(card, secs);
      S.results.signal[card] = r;
      const lines = [`${r.format} · ${fmt.rate(r.rate)} · ${r.channels} ch · ${r.frames} frames`];
      if (r.kind === "dsd") lines.push(`Native DSD${r.dsdRate ? " (" + fmt.rate(r.dsdRate) + ")" : ""}`);
      if (r.dop) lines.push(`DoP stream: ${r.dop.markerErrors ? r.dop.markerErrors + " marker errors" : "markers intact"}`);
      if (r.bitPerfect) lines.push(r.bitPerfect.perfect ? `BIT-PERFECT: ${r.bitPerfect.checked} samples match the file` : `NOT bit-perfect: ${r.bitPerfect.mismatches} of ${r.bitPerfect.checked} samples differ (volume, DSP or resampling active?)`);
      if (r.channelsOk === false) lines.push("Channels swapped or mixed: left should be 1 kHz, right 1.5 kHz");
      if (r.peakDbfs != null) lines.push(`Peak ${r.peakDbfs.toFixed(2)} dBFS`);
      if (r.glitches) lines.push(r.glitches.length ? `${r.glitches.length} discontinuities, first at ${r.glitches[0].atMs.toFixed(1)} ms` : "No discontinuities");
      if (r.silenceGaps) lines.push(r.silenceGaps.length ? `${r.silenceGaps.length} silence gaps: ${r.silenceGaps.slice(0, 4).map((g) => `${g.ms.toFixed(0)} ms @ ${(g.atMs / 1000).toFixed(2)} s`).join(", ")}` : "No silence gaps");
      if (r.xruns) lines.push(`${r.xruns} capture overruns on the probe side (not Roon's fault)`);
      if (r.note) lines.push(r.note);
      out.textContent = lines.join("\n");
    } catch (e) { out.textContent = "Error: " + e.message; }
  }

  // ---------------- report ----------------
  function buildReport() {
    const parts = scoreParts();
    return {
      tool: "roocky 1.0", generatedAt: new Date().toISOString(), demo: S.demo,
      target: S.results.connect || null, score: totalScore(parts), scoreParts: parts,
      zones: S.session ? S.session.zoneList().map((z) => ({ name: z.display_name, state: z.state, profile: profileFor(z)?.id || null, outputs: z.outputs?.map((o) => ({ name: o.display_name, volume: o.volume?.type || "fixed" })) })) : [],
      latency: S.results.latency ? { stats: S.results.latency.stats, timeouts: S.results.latency.timeouts, intervalMs: S.results.latency.interval } : null,
      soak: S.results.soak ? { minutes: S.results.soak.minutes, controlPing: S.results.soak.controlPing, outputDrops: S.results.soak.outputDrops, coreDrops: S.results.soak.coreDrops.length, zones: Object.values(S.results.soak.zones).map((z) => ({ name: z.name, playedSec: Math.round(z.playedMs / 1000), ticks: z.ticks, tickStats: z.tickStats, stalls: z.stalls, rebuffers: z.rebuffers, trackChanges: z.trackChanges.length, dropouts: z.dropouts })) } : null,
      transport: S.results.transport,
      network: { discovery: S.results.network.discovery || null, ports: S.results.network.ports?.results.filter((p) => p.open).map((p) => p.port) || null, ping: S.results.network.ping ? { stats: S.results.network.ping.stats, loss: S.results.network.ping.loss } : null, tcp: S.results.network.tcp ? S.results.network.tcp.stats : null },
      signal: S.results.signal
    };
  }
  function summaryText(rep) {
    const L = [];
    L.push(`roocky report · ${new Date().toLocaleString()}${rep.demo ? " · DEMO DATA, NOT MEASURED" : ""}`);
    if (rep.target) L.push(`Core: ${rep.target.core.name} ${rep.target.core.version} at ${rep.target.host}:${rep.target.port}`);
    L.push(`Score: ${rep.score ?? "not enough tests"}`);
    for (const p of rep.scoreParts) L.push(`  ${p.name.padEnd(20)} ${String(Math.round(p.v)).padStart(3)}  ${p.note}`);
    const names = rep.scoreParts.map((p) => p.name);
    for (const n of ["Control latency", "Stream stability", "Transport response", "Signal integrity", "Network path"]) if (!names.includes(n)) L.push(`  ${n.padEnd(20)}   –  not tested`);
    return L.join("\n");
  }
  function renderReport() {
    const rep = buildReport();
    const names = ["Control latency", "Stream stability", "Transport response", "Signal integrity", "Network path"];
    $("scoreBars").innerHTML = names.map((n) => {
      const p = rep.scoreParts.find((x) => x.name === n);
      const v = p ? Math.round(p.v) : null;
      const c = v == null ? "transparent" : v >= 85 ? css("--ok") : v >= 60 ? css("--warn") : css("--bad");
      return `<div class="bar"><span>${esc(n)}</span><span class="track"><span class="fill" style="width:${v ?? 0}%;background:${c}"></span></span><span class="val">${v ?? "not tested"}</span></div>`;
    }).join("");
    $("repText").textContent = summaryText(rep);
    renderHistory();
  }
  $("repJson").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(buildReport(), null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `roocky-report-${Date.now()}.json`; document.body.appendChild(a); a.click(); a.remove();
  });
  $("repCopy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(summaryText(buildReport())); log("info", "Summary copied"); } catch (_) { log("warn", "Clipboard blocked: select the text and copy it"); }
  });
  $("repSave").addEventListener("click", () => {
    const rep = buildReport();
    const h = loadJSON("roocky.history", []);
    h.unshift({ at: Date.now(), core: rep.target?.core?.name || "–", score: rep.score, rtt: rep.latency?.stats?.p95 ?? null, stalls: rep.soak ? rep.soak.zones.reduce((a, z) => a + z.stalls.length, 0) : null, demo: rep.demo });
    saveJSON("roocky.history", h.slice(0, 50)); renderHistory();
  });
  function renderHistory() {
    const h = loadJSON("roocky.history", []);
    $("histTable").tBodies[0].innerHTML = h.length ? h.map((r) => `<tr><td>${esc(new Date(r.at).toLocaleString())}</td><td>${esc(r.core)}</td><td class="num">${r.score ?? "–"}</td><td class="num">${fmt.ms(r.rtt)}</td><td class="num">${r.stalls ?? "–"}</td><td>${r.demo ? '<span class="tag warn">demo</span>' : ""}</td></tr>`).join("") : `<tr><td colspan="6" class="muted">Nothing saved yet.</td></tr>`;
  }

  function ready() {
    if (S.session && S.session.phase === "ready") return true;
    log("warn", "Connect to your Core first (or open the demo).");
    return false;
  }

  // ---------------- boot ----------------
  route(); detectProbe(); renderBridges(); renderHistory();
  if (location.protocol === "https:" && onLan) log("info", "Opened over https: Chrome will ask to allow local network access when you connect. Allow it.");
}
