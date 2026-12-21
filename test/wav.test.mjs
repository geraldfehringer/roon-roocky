import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { analyze } from "../probe/src/analyze.mjs";

// The browser's WAV generator and the probe's analyser must agree on every sample.
test("browser test-tone WAV is recognised as bit-perfect by the probe", async () => {
  const ctx = { TextEncoder, Blob, console };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../web/js/core.js", import.meta.url), "utf8"), ctx);
  const w = ctx.Roocky.makeWav(96000, 1);
  const buf = Buffer.from(await w.blob.arrayBuffer());
  assert.equal(buf.length, w.bytes);
  const pcm = buf.subarray(buf.indexOf("data") + 8);
  const r = analyze(pcm, { format: "S24_3LE", rate: 96000, channels: 2 });
  assert.equal(r.bitPerfect.perfect, true);
});
