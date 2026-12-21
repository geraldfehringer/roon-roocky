import { sampleAt } from "../probe/src/analyze.mjs";

/** Build an interleaved stereo capture of the roocky reference tone, optionally damaged. */
export function toneCapture(fs, secs, { scale = 1, swap = false, gapAt = null, gapMs = 10, dropAt = null, drop = 37, format = "S32_LE" } = {}) {
  const n = Math.round(fs * secs);
  let L = [], R = [];
  for (let i = 0; i < n; i++) {
    let l = Math.round(sampleAt(i, fs, 1000) * scale), r = Math.round(sampleAt(i, fs, 1500) * scale);
    if (swap) [l, r] = [r, l];
    L.push(l); R.push(r);
  }
  if (gapAt != null) { const g = Math.round((fs * gapMs) / 1000), at = Math.round(gapAt * fs); L.splice(at, 0, ...new Array(g).fill(0)); R.splice(at, 0, ...new Array(g).fill(0)); }
  if (dropAt != null) { const at = Math.round(dropAt * fs); L.splice(at, drop); R.splice(at, drop); }
  const bps = format === "S24_3LE" ? 3 : format === "S16_LE" ? 2 : 4;
  const b = Buffer.alloc(L.length * 2 * bps);
  for (let i = 0; i < L.length; i++) for (const [c, v] of [[0, L[i]], [1, R[i]]]) {
    const o = (i * 2 + c) * bps;
    if (format === "S32_LE") b.writeInt32LE(v * 256, o);
    else if (format === "S24_LE") b.writeInt32LE(v, o);
    else if (format === "S24_3LE") b.writeIntLE(v, o, 3);
    else b.writeInt16LE(v >> 8, o);
  }
  return b;
}
