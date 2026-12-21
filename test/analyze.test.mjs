import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../probe/src/analyze.mjs";
import { toneCapture } from "./helpers.mjs";

const pcm = (rate, format = "S32_LE") => ({ format, rate, channels: 2 });

test("clean 96 kHz tone is bit-perfect", () => {
  const r = analyze(toneCapture(96000, 2), pcm(96000));
  assert.equal(r.toneLocked, true);
  assert.equal(r.bitPerfect.perfect, true);
  assert.equal(r.glitches.length, 0);
  assert.equal(r.silenceGaps.length, 0);
});

for (const [rate, format] of [[44100, "S24_3LE"], [192000, "S24_LE"], [768000, "S32_LE"]]) {
  test(`bit-perfect at ${rate} Hz ${format}`, () => {
    const r = analyze(toneCapture(rate, 1, { format }), pcm(rate, format));
    assert.equal(r.bitPerfect.perfect, true);
  });
}

test("a 10 ms dropout shows as a silence gap", () => {
  const r = analyze(toneCapture(96000, 3, { gapAt: 1.2 }), pcm(96000));
  assert.equal(r.silenceGaps.length, 1);
  assert.ok(Math.abs(r.silenceGaps[0].ms - 10) < 0.5);
  assert.equal(r.bitPerfect.perfect, false);
});

test("dropped samples are found as a discontinuity", () => {
  const r = analyze(toneCapture(96000, 3, { dropAt: 1.5 }), pcm(96000));
  assert.equal(r.glitches.length, 1);
  assert.ok(r.bitPerfect.relocks >= 1);
});

test("volume change is detected as not bit-perfect, without false glitches", () => {
  const r = analyze(toneCapture(96000, 2, { scale: 0.9 }), pcm(96000));
  assert.equal(r.toneLocked, true);
  assert.equal(r.bitPerfect.perfect, false);
  assert.equal(r.glitches.length, 0);
});

test("swapped channels are reported", () => {
  const r = analyze(toneCapture(96000, 2, { swap: true }), pcm(96000));
  assert.equal(r.channelsOk, false);
});

test("16-bit delivery of a 24-bit file is not bit-perfect", () => {
  const r = analyze(toneCapture(48000, 1, { format: "S16_LE" }), pcm(48000, "S16_LE"));
  assert.equal(r.bitPerfect.perfect, false);
  assert.match(r.note, /16-bit/);
});

test("music (noise) is not mistaken for the tone", () => {
  const b = Buffer.alloc(96000 * 2 * 4);
  for (let i = 0; i < b.length; i += 4) b.writeInt32LE(Math.round((Math.random() - 0.5) * 2 ** 30) & ~255, i);
  const r = analyze(b, pcm(96000));
  assert.equal(r.toneLocked, false);
  assert.equal(r.bitPerfect, undefined);
});

test("native DSD idle-pattern gap is found", () => {
  const d = Buffer.alloc(352800 * 8);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 256) | 0;
  d.fill(0x69, 1000000, 1020000);
  const r = analyze(d, { format: "DSD_U32_BE", rate: 352800, channels: 2 });
  assert.equal(r.kind, "dsd");
  assert.equal(r.silenceGaps.length, 1);
});

test("DoP markers are recognised", () => {
  const n = 176400, b = Buffer.alloc(n * 2 * 4);
  for (let i = 0; i < n; i++) {
    const m = i % 2 ? 0xfa : 0x05;
    for (let c = 0; c < 2; c++) b.writeInt32LE(((m << 16) | ((Math.random() * 65536) | 0)) << 8, (i * 2 + c) * 4);
  }
  const r = analyze(b, pcm(176400));
  assert.equal(r.kind, "dop");
  assert.equal(r.dop.markerErrors, 0);
});
