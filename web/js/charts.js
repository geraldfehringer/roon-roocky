/* roocky — small dependency-free charts (SVG) and the live strata timeline (canvas). */
(function (global) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";

  function clear(svg) { while (svg.firstChild) svg.removeChild(svg.firstChild); }
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  /** Scatter/line of samples over index. series: [{values:[{x,y}], colour}] ; marks: [{x, colour}] */
  function timeSeries(svg, series, opts = {}) {
    clear(svg);
    const W = svg.clientWidth || 600, H = svg.clientHeight || 200;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const L = 52, R = 12, T = 12, B = 24;
    const all = series.flatMap((s) => s.values);
    if (!all.length) {
      el("text", { x: W / 2, y: H / 2, "text-anchor": "middle" }, svg).textContent = opts.empty || "No data yet";
      return;
    }
    const xmax = Math.max(...all.map((p) => p.x), ...(opts.marks || []).map((m) => m.x), 1), xmin = Math.min(...all.map((p) => p.x), 0);
    const ymax = niceMax(opts.ymax ?? Math.max(...all.map((p) => p.y)) * 1.05);
    const sx = (x) => L + ((x - xmin) / (xmax - xmin || 1)) * (W - L - R);
    const sy = (y) => T + (1 - Math.min(y, ymax) / ymax) * (H - T - B);
    for (let i = 0; i <= 4; i++) {
      const y = (ymax * i) / 4;
      el("line", { x1: L, x2: W - R, y1: sy(y), y2: sy(y), stroke: css("--line"), "stroke-width": 1 }, svg);
      el("text", { x: L - 6, y: sy(y) + 4, "text-anchor": "end" }, svg).textContent = y >= 100 ? Math.round(y) : +y.toFixed(1);
    }
    if (opts.unit) el("text", { x: L - 6, y: T - 2 + 0, "text-anchor": "end" }, svg);
    for (const m of opts.marks || []) el("line", { x1: sx(m.x), x2: sx(m.x), y1: T, y2: H - B, stroke: m.colour || css("--bad"), "stroke-width": 2, opacity: 0.55 }, svg);
    for (const s of series) {
      if (s.line) {
        el("polyline", { points: s.values.map((p) => `${sx(p.x)},${sy(p.y)}`).join(" "), fill: "none", stroke: s.colour, "stroke-width": 1.5, opacity: 0.7 }, svg);
      }
      for (const p of s.values) el("circle", { cx: sx(p.x), cy: sy(p.y), r: s.r || 2, fill: p.y > ymax ? css("--bad") : s.colour }, svg);
    }
    if (opts.xlabel) el("text", { x: W - R, y: H - 6, "text-anchor": "end" }, svg).textContent = opts.xlabel;
    if (opts.ylabel) el("text", { x: L + 4, y: T + 10 }, svg).textContent = opts.ylabel;
  }

  function hist(svg, values, opts = {}) {
    clear(svg);
    const W = svg.clientWidth || 600, H = svg.clientHeight || 140;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    if (!values.length) return;
    const s = [...values].sort((a, b) => a - b);
    const hi = s[Math.floor(s.length * 0.995)] || s[s.length - 1];
    const lo = s[0];
    const bins = Math.min(60, Math.max(10, Math.round(Math.sqrt(values.length) * 2)));
    const h = global.Roocky.histogram(values.map((v) => Math.min(v, hi)), bins, lo, hi);
    const m = Math.max(...h);
    const L = 52, R = 12, T = 8, B = 24, bw = (W - L - R) / bins;
    h.forEach((c, i) => {
      const bh = (c / m) * (H - T - B);
      el("rect", { x: L + i * bw + 1, y: H - B - bh, width: Math.max(1, bw - 2), height: bh, fill: css("--accent"), rx: 2 }, svg);
    });
    el("text", { x: L, y: H - 6 }, svg).textContent = `${lo.toFixed(2)} ms`;
    el("text", { x: W - R, y: H - 6, "text-anchor": "end" }, svg).textContent = `${hi.toFixed(2)} ms (99.5th pct)`;
    if (opts.label) el("text", { x: L, y: T + 10 }, svg).textContent = opts.label;
  }

  /** Strata: one horizontal band per zone, rolling time window. */
  class Strata {
    constructor(canvas) {
      this.c = canvas;
      this.ctx = canvas.getContext("2d");
      this.windowMs = 5 * 60 * 1000;
      this.lanes = new Map(); // zone_id -> {name, ticks:[t], spans:[{t0,t1,kind}], state}
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
      this.resize();
      const loop = () => { this.draw(); this.raf = requestAnimationFrame(loop); };
      this.raf = requestAnimationFrame(loop);
    }
    resize() {
      const dpr = window.devicePixelRatio || 1;
      const w = this.c.clientWidth || 600;
      const lanes = Math.max(3, this.lanes.size);
      const h = Math.min(520, 40 + lanes * 54);
      this.c.style.height = h + "px";
      this.c.width = Math.round(w * dpr); this.c.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.W = w; this.H = h;
    }
    lane(id, name) {
      if (!this.lanes.has(id)) { this.lanes.set(id, { name, ticks: [], spans: [], state: "stopped", open: null }); this.resize(); }
      const l = this.lanes.get(id); if (name) l.name = name; return l;
    }
    remove(id) { this.lanes.delete(id); this.resize(); }
    tick(id, t) { this.lane(id).ticks.push(t); }
    /** kind: loading | stall | idle ; call start then end */
    spanStart(id, kind, t) { const l = this.lane(id); if (l.open && l.open.kind === kind) return; this.spanEnd(id, t); l.open = { kind, t0: t, t1: null }; l.spans.push(l.open); }
    spanEnd(id, t) { const l = this.lanes.get(id); if (l && l.open) { l.open.t1 = t; l.open = null; } }
    draw() {
      const { ctx, W, H } = this;
      const now = Date.now(), t0 = now - this.windowMs;
      ctx.fillStyle = "#0c0d0e"; ctx.fillRect(0, 0, W, H);
      const L = 150, R = 12, top = 10, bottom = 24;
      const lanes = [...this.lanes.values()];
      const n = Math.max(lanes.length, 1);
      const lh = (H - top - bottom) / n;
      const x = (t) => L + ((t - t0) / this.windowMs) * (W - L - R);
      // time grid every minute
      ctx.strokeStyle = "#1f2125"; ctx.lineWidth = 1; ctx.fillStyle = "#6c707a"; ctx.font = "11px ui-monospace, monospace";
      const mins = this.windowMs / 60000, step = mins <= 1 ? 1 / 6 : mins <= 5 ? 1 : 5;
      for (let m = 0; m <= mins + 1e-9; m += step) {
        const gx = x(now - m * 60000);
        ctx.beginPath(); ctx.moveTo(gx, top); ctx.lineTo(gx, H - bottom); ctx.stroke();
        const lab = m === 0 ? "now" : step < 1 ? `-${Math.round(m * 60)} s` : `-${m} min`;
        ctx.fillText(lab, Math.max(L, gx - (m === 0 ? 22 : 18)), H - 8);
      }
      if (!lanes.length) {
        ctx.fillStyle = "#6c707a"; ctx.font = "14px system-ui"; ctx.fillText("Waiting for zones…", L, top + 40);
        return;
      }
      lanes.forEach((l, i) => {
        const y0 = top + i * lh, ym = y0 + lh / 2;
        // stratum band with a subtle rock-layer gradient
        const g = ctx.createLinearGradient(0, y0, 0, y0 + lh);
        g.addColorStop(0, i % 2 ? "#17181b" : "#141518"); g.addColorStop(1, i % 2 ? "#1b1c20" : "#18191c");
        ctx.fillStyle = g; ctx.fillRect(L, y0 + 2, W - L - R, lh - 4);
        ctx.fillStyle = "#d9dbe0"; ctx.font = "500 13px system-ui";
        ctx.fillText(l.name.length > 18 ? l.name.slice(0, 17) + "…" : l.name, 8, ym + 4);
        // spans
        for (const s of l.spans) {
          const a = Math.max(s.t0, t0), b = s.t1 ?? now;
          if (b < t0) continue;
          ctx.fillStyle = s.kind === "stall" ? "rgba(255,90,79,.85)" : s.kind === "loading" ? "rgba(255,176,32,.55)" : "rgba(58,61,68,.6)";
          if (s.kind === "stall") {
            // draw a crack
            const xa = x(a), xb = Math.max(x(b), xa + 3);
            ctx.fillRect(xa, y0 + 4, xb - xa, lh - 8);
            ctx.strokeStyle = "#ff5a4f"; ctx.lineWidth = 2; ctx.beginPath();
            ctx.moveTo(xa, y0 + 2); ctx.lineTo(xa + 4, ym - 4); ctx.lineTo(xa - 2, ym + 4); ctx.lineTo(xa + 3, y0 + lh - 2); ctx.stroke();
          } else {
            ctx.fillRect(x(a), ym - lh * 0.22, Math.max(2, x(b) - x(a)), lh * 0.44);
          }
        }
        // ticks
        ctx.fillStyle = "#2fd39a";
        let prev = null;
        for (const t of l.ticks) {
          if (t < t0) { prev = t; continue; }
          const gap = prev ? t - prev : 1000;
          const hh = Math.min(lh * 0.42, 6 + Math.abs(gap - 1000) / 40);
          ctx.fillStyle = gap > 1600 ? "#ffb020" : "#2fd39a";
          ctx.fillRect(x(t) - 1, ym - hh / 2, 2, hh);
          prev = t;
        }
        // trim memory
        if (l.ticks.length > 4000) l.ticks.splice(0, l.ticks.length - 3000);
        if (l.spans.length > 500) l.spans.splice(0, l.spans.length - 400);
      });
    }
  }

  global.RoockyCharts = { timeSeries, hist, Strata, css };
})(window);
