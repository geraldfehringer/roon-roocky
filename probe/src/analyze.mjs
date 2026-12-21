// roocky probe — analysis of a raw ALSA capture taken at a bridge-lab loopback card.
// Pure functions, no I/O, so they can be tested without sound hardware.
//
// The reference signal matches web/js/core.js: 24-bit, left 1000 Hz, right 1500 Hz, amplitude 0.5,
// x[n] = round(0.5 * 2^23 * sin(2*pi*f*n/fs)). It is periodic with P = fs / gcd(fs, 500).

export const TONE = { left: 1000, right: 1500, amp: 0.5, bits: 24 };
const FULL = 2 ** 23;

export function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }
export function sampleAt(n, fs, f) { return Math.round(TONE.amp * FULL * Math.sin((2 * Math.PI * f * n) / fs)); }

const PCM = {
  S16_LE: { bytes: 2, read: (b, o) => b.readInt16LE(o) * 256, depth: 16 },
  S24_LE: { bytes: 4, read: (b, o) => (b.readInt32LE(o) << 8) >> 8, depth: 24 },
  S24_3LE: { bytes: 3, read: (b, o) => b.readIntLE(o, 3), depth: 24 },
  S32_LE: { bytes: 4, read: (b, o) => b.readInt32LE(o), depth: 32 },
  FLOAT_LE: { bytes: 4, read: (b, o) => Math.round(b.readFloatLE(o) * FULL), depth: 24 }
};
const DSD = { DSD_U8: 1, DSD_U16_LE: 2, DSD_U16_BE: 2, DSD_U32_LE: 4, DSD_U32_BE: 4 };

export function isSupported(format) { return !!(PCM[format] || DSD[format]); }

/** Decode interleaved PCM to per-channel Int32Array in 24-bit units. */
export function decodePcm(buf, format, channels) {
  const f = PCM[format];
  const frames = Math.floor(buf.length / (f.bytes * channels));
  const ch = Array.from({ length: channels }, () => new Int32Array(frames));
  let lowBitsUsed = false;
  for (let i = 0, o = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++, o += f.bytes) {
      let v = f.read(buf, o);
      if (format === "S32_LE") { if (v & 0xff) lowBitsUsed = true; v = v >> 8; }
      ch[c][i] = v;
    }
  }
  return { ch, frames, lowBitsUsed };
}

function rms(a, s, e) { let x = 0; for (let i = s; i < e; i++) x += a[i] * a[i]; return Math.sqrt(x / Math.max(1, e - s)); }

/** Power at 1000 Hz and 1500 Hz (single-bin DFT) and total power over n samples from s. */
function tonePower(x, fs, s, n) {
  let c1 = 0, s1 = 0, c2 = 0, s2 = 0, tot = 0;
  const w1 = (2 * Math.PI * TONE.left) / fs, w2 = (2 * Math.PI * TONE.right) / fs;
  for (let i = 0; i < n; i++) {
    const v = x[s + i];
    c1 += v * Math.cos(w1 * i); s1 += v * Math.sin(w1 * i);
    c2 += v * Math.cos(w2 * i); s2 += v * Math.sin(w2 * i);
    tot += v * v;
  }
  // a pure sine of amplitude A over whole periods has |X|^2 = (A n / 2)^2 and total power A^2 n / 2
  return { p1: (2 * (c1 * c1 + s1 * s1)) / n, p2: (2 * (c2 * c2 + s2 * s2)) / n, total: tot };
}

function silenceRuns(L, R, fs, thr, minMs) {
  const out = [], min = Math.round((fs * minMs) / 1000);
  let start = -1;
  for (let i = 0; i <= L.length; i++) {
    const quiet = i < L.length && Math.abs(L[i]) <= thr && (!R || Math.abs(R[i]) <= thr);
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      if (i - start >= min) out.push({ start, end: i, atMs: (start / fs) * 1000, ms: ((i - start) / fs) * 1000, edge: start === 0 || i === L.length });
      start = -1;
    }
  }
  return out;
}

/** Compare a channel to the reference sequence; re-lock after every break. */
function bitCompare(x, fs, f, from, to) {
  const P = fs / gcd(fs, gcd(TONE.left, TONE.right));
  const ref = new Int32Array(P);
  for (let n = 0; n < P; n++) ref[n] = sampleAt(n, fs, f);
  const W = Math.min(48, P);
  const lock = (pos) => {
    for (let k = 0; k < P; k++) {
      let ok = true;
      for (let j = 0; j < W && pos + j < to; j++) if (ref[(k + j) % P] !== x[pos + j]) { ok = false; break; }
      if (ok) return k;
    }
    return -1;
  };
  let k = lock(from);
  if (k < 0) return { locked: false, checked: to - from, mismatches: to - from, breaks: [] };
  let mism = 0, checked = 0;
  const breaks = [];
  for (let i = from; i < to; i++) {
    const expect = ref[(k + i - from) % P];
    checked++;
    if (x[i] !== expect) {
      mism++;
      if (mism > 2000) return { locked: true, checked, mismatches: mism, breaks, aborted: true };
      if (breaks.length && i - breaks[breaks.length - 1].tried < 64) continue;
      // find where the stream picks up the reference again (after a dropout or repeat)
      const nk = lock(i);
      if (nk >= 0) { breaks.push({ at: i, tried: i }); k = (nk - (i - from)) % P; if (k < 0) k += P; }
      else breaks.push({ at: -1, tried: i });
    }
  }
  return { locked: true, checked, mismatches: mism, breaks };
}

export function analyzePcm(buf, { format, rate, channels }) {
  const { ch, frames, lowBitsUsed } = decodePcm(buf, format, channels);
  const L = ch[0], R = channels > 1 ? ch[1] : null;
  const res = { kind: "pcm", format, rate, channels, frames, seconds: frames / rate };
  if (!frames) return Object.assign(res, { note: "No samples captured." });
  let peak = 0;
  for (let i = 0; i < frames; i++) { const a = Math.abs(L[i]); if (a > peak) peak = a; if (R) { const b = Math.abs(R[i]); if (b > peak) peak = b; } }
  res.peakDbfs = peak ? 20 * Math.log10(peak / FULL) : -Infinity;

  // DoP: marker byte (bits 23..16) alternates 0x05 / 0xFA every frame
  let dopFrames = 0, markerErrors = 0, prev = -1;
  for (let i = 0; i < frames; i++) {
    const m = (L[i] >> 16) & 0xff;
    if (m === 0x05 || m === 0xfa) { dopFrames++; if (prev >= 0 && m === prev) markerErrors++; prev = m; } else if (prev >= 0) { markerErrors++; prev = -1; }
  }
  if (dopFrames > frames * 0.9) {
    res.kind = "dop";
    res.dop = { frames: dopFrames, markerErrors, dsdRate: rate * 16 };
    res.note = `DoP stream carrying DSD at ${(rate * 16 / 1e6).toFixed(4)} MHz. ${markerErrors ? markerErrors + " marker breaks: the DSD stream was interrupted." : "Markers intact over the whole capture."}`;
    return res;
  }

  const gaps = silenceRuns(L, R, rate, 2, 2);
  res.silenceGaps = gaps.filter((g) => !g.edge).map(({ atMs, ms }) => ({ atMs, ms }));
  res.edgeSilenceMs = gaps.filter((g) => g.edge).reduce((a, g) => a + g.ms, 0);
  // active region = first to last non-silent sample
  let s = 0, e = frames;
  if (gaps.length && gaps[0].start === 0) s = gaps[0].end;
  if (gaps.length && gaps[gaps.length - 1].end === frames) e = gaps[gaps.length - 1].start;
  if (e - s < rate * 0.05) return Object.assign(res, { note: "Only silence captured. Is something playing on this zone?" });

  const sig = rms(L, s, e) || 1;
  // Which tone is on which channel: DFT power at 1000 and 1500 Hz over a whole number of periods.
  const P = rate / gcd(rate, gcd(TONE.left, TONE.right));
  const n = Math.min(e - s, Math.max(P, Math.floor(Math.min(e - s, rate) / P) * P));
  const tl = tonePower(L, rate, s, n), tr = R ? tonePower(R, rate, s, n) : null;
  const pure = (t) => t && (t.p1 + t.p2) / (t.total || 1) > 0.98;
  if (pure(tl) && (!R || pure(tr))) {
    const straight = tl.p1 > tl.p2 && (!tr || tr.p2 > tr.p1);
    const crossed = tl.p2 > tl.p1 && (!tr || tr.p1 > tr.p2);
    res.toneLocked = straight;
    res.channelsOk = straight ? true : crossed ? false : null;
  } else {
    res.toneLocked = false;
    res.channelsOk = null;
  }

  if (res.toneLocked || res.channelsOk === false) {
    // discontinuities: residual spikes relative to the local tone level
    const c = 2 * Math.cos((2 * Math.PI * TONE.left) / rate);
    const thr = Math.max(64, sig * 0.02);
    const glitches = [];
    let last = -rate;
    const x = res.channelsOk === false && R ? R : L; // the 1 kHz channel
    for (let i = Math.max(s, 1); i < e - 1; i++) {
      const r = x[i + 1] + x[i - 1] - c * x[i];
      if (Math.abs(r) > thr && i - last > rate * 0.005) { glitches.push({ atMs: (i / rate) * 1000, size: Math.round(Math.abs(r)) }); last = i; }
    }
    res.glitches = glitches;
    if (!lowBitsUsed && format !== "FLOAT_LE" && res.channelsOk) {
      const bl = bitCompare(L, rate, TONE.left, s, e);
      const br = R ? bitCompare(R, rate, TONE.right, s, e) : { checked: 0, mismatches: 0, breaks: [], locked: true };
      res.bitPerfect = { checked: bl.checked + br.checked, mismatches: bl.mismatches + br.mismatches, perfect: bl.locked && br.locked && bl.mismatches + br.mismatches === 0, relocks: bl.breaks.filter((b) => b.at >= 0).length + br.breaks.filter((b) => b.at >= 0).length };
      if (PCM[format].depth === 16) res.note = "The bridge received 16-bit audio, so a 24-bit file cannot be bit-perfect here. Check the zone's bit depth in Device Setup.";
    } else if (lowBitsUsed) {
      res.bitPerfect = { checked: e - s, mismatches: e - s, perfect: false, relocks: 0 };
      res.note = "The low 8 bits of the 32-bit stream are in use, so Roon changed the samples (volume, DSP, dither or resampling).";
    }
  } else {
    res.note = "This isn't the roocky tone (music or another file is playing), so only gaps were checked.";
  }
  return res;
}

export function analyzeDsd(buf, { format, rate, channels }) {
  const bpf = DSD[format] * channels; // bytes per frame
  const frames = Math.floor(buf.length / bpf);
  const dsdRate = rate * DSD[format] * 8;
  const res = { kind: "dsd", format, rate, channels, frames, dsdRate, seconds: frames / rate };
  // DSD has no true zero; long runs of the idle pattern (0x69/0x96) or of 0x00 mean silence or a dropout
  const minBytes = Math.round(((dsdRate / 8) * channels) / 1000) * 2; // 2 ms
  const gaps = [];
  let start = -1;
  for (let i = 0; i <= buf.length; i++) {
    const v = i < buf.length ? buf[i] : -1;
    const idle = v === 0x69 || v === 0x96 || v === 0x00 || v === 0x55 || v === 0xaa;
    if (idle && start < 0) start = i;
    if (!idle && start >= 0) {
      if (i - start >= minBytes) gaps.push({ atMs: (start / (bpf * rate)) * 1000, ms: ((i - start) / (bpf * rate)) * 1000, edge: start === 0 || i === buf.length });
      start = -1;
    }
  }
  res.silenceGaps = gaps.filter((g) => !g.edge).map(({ atMs, ms }) => ({ atMs, ms }));
  res.edgeSilenceMs = gaps.filter((g) => g.edge).reduce((a, g) => a + g.ms, 0);
  res.note = `Native DSD (${format}) at ${(dsdRate / 1e6).toFixed(4)} MHz per channel. Checked for idle-pattern gaps; DSD cannot be compared bit for bit with the roocky tone.`;
  return res;
}

export function analyze(buf, params) {
  if (PCM[params.format]) return analyzePcm(buf, params);
  if (DSD[params.format]) return analyzeDsd(buf, params);
  return { kind: "unknown", format: params.format, note: `Format ${params.format} is not analysed by roocky yet.` };
}
