// roocky probe — bridge-lab capture. Reads what Roon Bridge is playing into an ALSA loopback card
// (snd-aloop) and records the other end of that loopback with arecord.
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { analyze, isSupported } from "./analyze.mjs";

const ASOUND = process.env.ROOCKY_ASOUND || "/proc/asound";

async function read(p) { try { return await fs.readFile(p, "utf8"); } catch (_) { return null; } }

export function parseHwParams(text) {
  if (!text || /closed/.test(text)) return null;
  const get = (k) => (text.match(new RegExp(`^${k}:\\s*(\\S+)`, "m")) || [])[1];
  return { format: get("format"), channels: +get("channels"), rate: +get("rate"), access: get("access") };
}

/** Loopback cards, with what is currently being played into them (device 0 = playback side). */
export async function listLoopbacks() {
  const cardsTxt = (await read(`${ASOUND}/cards`)) || "";
  const cards = [];
  for (const m of cardsTxt.matchAll(/^\s*(\d+)\s+\[(\S+)\s*\]:\s*(\S+)\s+-\s+(.*)$/gm)) {
    const [, index, id, driver] = m;
    if (!/loopback/i.test(driver) && !/Loopback/.test(m[4])) continue;
    const base = `${ASOUND}/card${index}/pcm0p/sub0`;
    const hw = parseHwParams(await read(`${base}/hw_params`));
    const status = await read(`${base}/status`);
    const state = status && !/closed/.test(status) ? (status.match(/state:\s*(\S+)/) || [])[1] : "closed";
    cards.push({ id, index: +index, playback: hw ? Object.assign({ state }, hw) : { state: "closed" } });
  }
  return cards;
}

export async function capture(cardId, seconds = 10) {
  const cards = await listLoopbacks();
  const card = cards.find((c) => c.id === cardId);
  if (!card) throw new Error(`Loopback card ${cardId} not found`);
  const pb = card.playback;
  if (!pb || pb.state === "closed" || !pb.format) throw new Error(`Nothing is playing into ${cardId}. Start playback on that zone in Roon first.`);
  if (!isSupported(pb.format)) throw new Error(`Format ${pb.format} is not supported by the analyser`);
  seconds = Math.max(1, Math.min(300, seconds | 0));
  const args = ["-q", "-D", `hw:CARD=${cardId},DEV=1,SUBDEV=0`, "-f", pb.format, "-r", String(pb.rate), "-c", String(pb.channels), "-t", "raw", "-d", String(seconds), "-"];
  const chunks = [];
  let err = "";
  const code = await new Promise((resolve, reject) => {
    const p = spawn("arecord", args);
    p.stdout.on("data", (d) => chunks.push(d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => reject(new Error("arecord is not available: " + e.message)));
    p.on("close", resolve);
  });
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error(`arecord returned no audio (exit ${code}): ${err.trim()}`);
  const res = analyze(buf, pb);
  res.card = cardId;
  res.xruns = (err.match(/overrun/gi) || []).length;
  return res;
}
