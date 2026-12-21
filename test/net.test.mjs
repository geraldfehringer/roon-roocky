import { test } from "node:test";
import assert from "node:assert/strict";
import { soodQuery, soodParse, parsePing, isPrivateIPv4, tcpConnect } from "../probe/src/net.mjs";
import { parseHwParams } from "../probe/src/capture.mjs";
import net from "node:net";

test("SOOD query round-trips through the parser", () => {
  const q = Buffer.from(soodQuery({ query_service_id: "abc", _tid: "x" }));
  q.write("R", 5);
  const m = soodParse(q, { address: "10.0.0.2", port: 9003 });
  assert.equal(m.type, "R");
  assert.deepEqual(m.props, { query_service_id: "abc", _tid: "x" });
});

test("ping output parsing keeps lost packets as null", () => {
  const s = parsePing("64 bytes from 10.0.0.2: icmp_seq=1 ttl=64 time=0.412 ms\n64 bytes: icmp_seq=3 ttl=64 time=1.2 ms", 4);
  assert.deepEqual(s, [0.412, null, 1.2, null]);
});

test("only private IPv4 targets are allowed", () => {
  assert.deepEqual(["192.168.1.5", "10.1.2.3", "172.20.0.1", "127.0.0.1", "8.8.8.8", "172.40.0.1", "999.1.1.1", "example.com"].map(isPrivateIPv4),
    [true, true, true, true, false, false, false, false]);
});

test("ALSA hw_params parsing", () => {
  assert.deepEqual(parseHwParams("access: RW_INTERLEAVED\nformat: S32_LE\nsubformat: STD\nchannels: 2\nrate: 96000 (96000/1)\n"),
    { format: "S32_LE", channels: 2, rate: 96000, access: "RW_INTERLEAVED" });
  assert.equal(parseHwParams("closed\n"), null);
});

test("tcpConnect reports open and closed ports", async () => {
  const srv = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = srv.address().port;
  const open = await tcpConnect("127.0.0.1", port);
  srv.close();
  await new Promise((r) => srv.once("close", r));
  const closed = await tcpConnect("127.0.0.1", port);
  assert.equal(open.open, true);
  assert.equal(closed.open, false);
});
