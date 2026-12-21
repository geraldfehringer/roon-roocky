/* roocky — statistics, bridge profiles, bandwidth maths, test-signal generator. */
(function (global) {
  "use strict";

  // ---------- statistics ----------
  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function summarize(values) {
    const v = values.filter((x) => Number.isFinite(x));
    if (!v.length) return { n: 0 };
    const s = [...v].sort((a, b) => a - b);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
    // RFC 3550 style interarrival jitter on consecutive samples
    let j = 0;
    for (let i = 1; i < v.length; i++) j += (Math.abs(v[i] - v[i - 1]) - j) / 16;
    return { n: v.length, min: s[0], max: s[s.length - 1], mean, sd, p50: quantile(s, 0.5), p95: quantile(s, 0.95), p99: quantile(s, 0.99), jitter: j };
  }
  function histogram(values, bins, lo, hi) {
    const out = new Array(bins).fill(0);
    if (!values.length) return out;
    lo = lo ?? Math.min(...values); hi = hi ?? Math.max(...values);
    const w = (hi - lo) / bins || 1;
    for (const x of values) out[Math.min(bins - 1, Math.max(0, Math.floor((x - lo) / w)))]++;
    return out;
  }

  // ---------- bridge profiles ----------
  // Figures are what the makers or dealers publish for the hardware. Roon may cap a device lower
  // during certification; roocky marks that where a source says so. Always confirm in
  // Roon > Settings > Audio > (device) > Device Setup, which shows what Roon will actually send.
  const PROFILES = [
    {
      id: "ideon", name: "Ideon Audio eos / Absolute Stream", short: "Ideon",
      role: "Roon Ready streamer, USB out to DAC", colour: "#ff4f00",
      pcmMax: 384000, pcmBits: 32, dsd: "DSD512 (8xDSD)", dsdRate: 22579200, channels: 2,
      transport: "Ethernet (RJ45)",
      notes: "Dealer spec: PCM up to 384 kHz/32-bit, DSD up to 8xDSD depending on source. Built-in USB re-clocking.",
      source: "https://www.mimic-audio.com/products/ideon-audio-eos-stream-reference-streamer-music-server",
      match: /ideon|eos|absolute/i,
      roonSetup: ["Max PCM sample rate: 384 kHz", "DSD playback strategy: Native DSD", "Max DSD rate: DSD512", "Volume control: Fixed volume (for bit-perfect checks)"]
    },
    {
      id: "eversolo", name: "Eversolo DMP-A6 Gen 2 / DMP-A8", short: "Eversolo",
      role: "Roon Ready streamer/DAC", colour: "#2f80ed",
      pcmMax: 384000, pcmBits: 24, dsd: "DSD512 native", dsdRate: 22579200, channels: 2,
      transport: "Ethernet or Wi-Fi",
      notes: "Hardware spec is PCM 768 kHz/32-bit and DSD512, but users report Roon caps the A6 Gen 2 at 384 kHz/24-bit over Roon Ready (unconfirmed by Roon). roocky uses the 384/24 cap.",
      source: "https://community.roonlabs.com/t/roon-capping-eversolo-dmp-a6-gen-2-at-384-khz-despite-hardware-support-for-768-khz-ref-qdnq5h/295862",
      match: /eversolo|dmp-?a/i,
      roonSetup: ["Max PCM sample rate: 384 kHz", "Max bit depth: 24", "DSD playback strategy: Native DSD", "Max DSD rate: DSD512", "Test both Ethernet and Wi-Fi if you use Wi-Fi"]
    },
    {
      id: "nadac", name: "Merging NADAC (MERGING+ NADAC Player)", short: "NADAC",
      role: "Network-attached DAC (RAVENNA/AES67 inside, Roon Ready)", colour: "#00a389",
      pcmMax: 384000, pcmBits: 32, dsd: "DSD256 native", dsdRate: 11289600, channels: 2, channelsMax: 8,
      transport: "Ethernet (RAVENNA/AES67)",
      notes: "Published figures: PCM to 384 kHz (DXD 352.8), native DSD256, stereo and 8-channel models. roocky could not load Merging's spec page during research, so confirm these numbers for your unit.",
      source: "https://nadac.merging.com/product/specifications",
      match: /nadac|merging|anubis|hapi/i,
      roonSetup: ["Max PCM sample rate: 384 kHz (352.8 for DXD)", "DSD playback strategy: Native DSD", "Max DSD rate: DSD256", "Multichannel model: test with 6 or 8 channel files too", "Keep RAVENNA PTP traffic in mind: switches with IGMP snooping and no querier can starve it"]
    },
    {
      id: "antipodes", name: "Antipodes (K-series / Oladra / S-series player)", short: "Antipodes",
      role: "Server/player acting as Roon Ready endpoint", colour: "#b38f00",
      pcmMax: 768000, pcmBits: 32, dsd: "DSD512 (DAC-dependent)", dsdRate: 22579200, channels: 2,
      transport: "Ethernet",
      notes: "The limits follow the DAC attached over USB, I2S or S/PDIF, so roocky uses the widest typical USB case (768 kHz, DSD512). Set the real limits of your DAC in Roon.",
      source: "https://stereophile.com/content/antipodes-audio-k50-music-server",
      match: /antipodes|oladra|k50|k41|k22|s30|s40/i,
      roonSetup: ["Max PCM / DSD: as your DAC supports (USB: often 768 kHz / DSD512)", "S/PDIF output: max 192 kHz, DSD via DoP only at DSD64", "Volume control: Fixed volume"]
    }
  ];

  // Payload estimate. RAAT sends the stream the device accepts; the exact framing is not public,
  // so roocky adds a flat 8 % for packet, IP and TCP/UDP overhead and says so.
  const OVERHEAD = 1.08;
  function pcmMbps(rate, bits, ch) { return (rate * bits * ch * OVERHEAD) / 1e6; }
  function dsdMbps(dsdRate, ch) { return (dsdRate * ch * OVERHEAD) / 1e6; }
  function profilePeakMbps(p) {
    const ch = p.channelsMax || p.channels;
    return Math.max(pcmMbps(p.pcmMax, p.pcmBits, ch), dsdMbps(p.dsdRate, ch));
  }
  const DSD_RATES = { DSD64: 2822400, DSD128: 5644800, DSD256: 11289600, DSD512: 22579200, DSD1024: 45158400 };

  // ---------- test-signal generator ----------
  // Stereo 24-bit WAV, left 1000 Hz, right 1500 Hz, both at exactly -6.02 dBFS.
  // The waveform is periodic with period fs / gcd(fs, 500), so the probe can line up
  // any captured block with the file and compare it sample by sample (bit-perfect check).
  // Keep in sync with probe/capture.mjs.
  const TONE = { left: 1000, right: 1500, amp: 0.5, bits: 24 };
  function sampleAt(n, fs, f) {
    const full = 2 ** (TONE.bits - 1);
    return Math.round(TONE.amp * full * Math.sin((2 * Math.PI * f * n) / fs));
  }
  function makeWav(fs, seconds) {
    const ch = 2, bytes = 3, frames = Math.round(fs * seconds);
    const title = `roocky tone ${fs / 1000} kHz 24-bit`;
    // LIST/INFO chunk so Roon shows a readable title and artist
    const info = [["INAM", title], ["IART", "roocky"], ["IPRD", "roocky test signals"]];
    const enc = new TextEncoder();
    const infoParts = info.map(([id, txt]) => {
      let b = enc.encode(txt + "\0");
      if (b.length % 2) { const p = new Uint8Array(b.length + 1); p.set(b); b = p; }
      return { id, b };
    });
    const listSize = 4 + infoParts.reduce((a, p) => a + 8 + p.b.length, 0);
    const dataSize = frames * ch * bytes;
    const header = new ArrayBuffer(12 + 24 + 8 + listSize + 8);
    const dv = new DataView(header);
    let o = 0;
    const str = (s) => { for (const c of s) dv.setUint8(o++, c.charCodeAt(0)); };
    str("RIFF"); dv.setUint32(o, 4 + 24 + 8 + listSize + 8 + dataSize, true); o += 4; str("WAVE");
    str("fmt "); dv.setUint32(o, 16, true); o += 4; dv.setUint16(o, 1, true); o += 2; dv.setUint16(o, ch, true); o += 2;
    dv.setUint32(o, fs, true); o += 4; dv.setUint32(o, fs * ch * bytes, true); o += 4; dv.setUint16(o, ch * bytes, true); o += 2; dv.setUint16(o, 24, true); o += 2;
    str("LIST"); dv.setUint32(o, listSize, true); o += 4; str("INFO");
    for (const p of infoParts) { str(p.id); dv.setUint32(o, p.b.length, true); o += 4; new Uint8Array(header, o, p.b.length).set(p.b); o += p.b.length; }
    str("data"); dv.setUint32(o, dataSize, true); o += 4;
    // Body in chunks so large files don't need one giant allocation
    const parts = [header];
    const chunkFrames = 65536;
    // the waveform repeats every P frames; precompute one period
    const g = gcd(fs, gcd(TONE.left, TONE.right));
    const P = fs / g;
    const period = new Uint8Array(P * ch * bytes);
    for (let n = 0; n < P; n++) {
      const l = sampleAt(n, fs, TONE.left), r = sampleAt(n, fs, TONE.right);
      put24(period, n * 6, l); put24(period, n * 6 + 3, r);
    }
    for (let start = 0; start < frames; start += chunkFrames) {
      const nf = Math.min(chunkFrames, frames - start);
      const buf = new Uint8Array(nf * 6);
      for (let i = 0; i < nf; i++) {
        const p = ((start + i) % P) * 6;
        buf[i * 6] = period[p]; buf[i * 6 + 1] = period[p + 1]; buf[i * 6 + 2] = period[p + 2];
        buf[i * 6 + 3] = period[p + 3]; buf[i * 6 + 4] = period[p + 4]; buf[i * 6 + 5] = period[p + 5];
      }
      parts.push(buf);
    }
    return { blob: new Blob(parts, { type: "audio/wav" }), name: `roocky-tone-${fs}Hz-24bit.wav`, title, bytes: 12 + 24 + 8 + listSize + 8 + dataSize };
  }
  function put24(a, i, v) { if (v < 0) v += 0x1000000; a[i] = v & 255; a[i + 1] = (v >> 8) & 255; a[i + 2] = (v >> 16) & 255; }
  function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }

  // ---------- formatting ----------
  const fmt = {
    ms: (x) => (Number.isFinite(x) ? (x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : Math.round(x).toString()) + " ms" : "–"),
    num: (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–"),
    rate: (hz) => (hz >= 1e6 ? (hz / 1e6).toFixed(4).replace(/0+$/, "") + " MHz" : (hz / 1000).toFixed(1).replace(/\.0$/, "") + " kHz"),
    mbps: (x) => (x >= 100 ? Math.round(x) : x.toFixed(1)) + " Mbit/s",
    dur: (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(r).padStart(2, "0"); },
    time: (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    esc: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))
  };

  global.Roocky = { summarize, histogram, quantile, PROFILES, pcmMbps, dsdMbps, profilePeakMbps, DSD_RATES, OVERHEAD, TONE, makeWav, sampleAt, gcd, fmt };
})(window);
