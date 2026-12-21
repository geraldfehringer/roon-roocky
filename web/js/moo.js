/* roocky — MOO/1 client for the official Roon Extension API, browser edition.
 *
 * Wire format follows RoonLabs/node-roon-api (moo.js, moomsg.js, transport-websocket.js):
 *   ws://<core>:<http_port>/api, binary frames, each frame =
 *   "MOO/1 <VERB> <name>\nRequest-Id: <n>\n[Content-Length: <n>\nContent-Type: application/json\n]\n<body>"
 * VERB is REQUEST (either direction), CONTINUE (streaming reply) or COMPLETE (final reply).
 */
(function (global) {
  "use strict";

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function now() { return performance.now(); }

  function buildFrame(verb, name, requestId, body) {
    let header = `MOO/1 ${verb} ${name}\nRequest-Id: ${requestId}\n`;
    let bodyBytes = null;
    if (body !== undefined) {
      bodyBytes = enc.encode(JSON.stringify(body));
      header += `Content-Length: ${bodyBytes.length}\nContent-Type: application/json\n`;
    }
    const head = enc.encode(header + "\n");
    if (!bodyBytes) return head;
    const out = new Uint8Array(head.length + bodyBytes.length);
    out.set(head, 0);
    out.set(bodyBytes, head.length);
    return out;
  }

  function parseFrame(data) {
    const buf = typeof data === "string" ? enc.encode(data) : new Uint8Array(data);
    const msg = { headers: {} };
    let s = 0, firstLine = true;
    for (let e = 0; e < buf.length; e++) {
      if (buf[e] !== 0x0a) continue;
      if (firstLine) {
        const line = dec.decode(buf.subarray(s, e));
        const m = line.match(/^MOO\/([0-9]+) ([A-Z]+) (.*)/);
        if (!m) throw new Error("MOO: bad first line: " + line);
        msg.verb = m[2];
        if (msg.verb === "REQUEST") {
          const mm = m[3].match(/([^/]+)\/(.*)/);
          if (!mm) throw new Error("MOO: bad request line: " + line);
          msg.service = mm[1];
          msg.name = mm[2];
        } else {
          msg.name = m[3];
        }
        firstLine = false;
      } else if (s === e) {
        // blank line: end of header
        if (msg.request_id === undefined) throw new Error("MOO: missing Request-Id");
        if (msg.content_length > 0) {
          const raw = buf.subarray(e + 1, e + 1 + msg.content_length);
          if (msg.content_type === "application/json") msg.body = JSON.parse(dec.decode(raw));
          else msg.body = raw;
        }
        return msg;
      } else {
        const line = dec.decode(buf.subarray(s, e));
        const m = line.match(/([^:]+): *(.*)/);
        if (!m) throw new Error("MOO: bad header: " + line);
        if (m[1] === "Content-Type") msg.content_type = m[2];
        else if (m[1] === "Content-Length") msg.content_length = parseInt(m[2], 10);
        else if (m[1] === "Request-Id") msg.request_id = m[2];
        else msg.headers[m[1]] = m[2];
      }
      s = e + 1;
    }
    throw new Error("MOO: message lacks header terminator");
  }

  /**
   * MooConnection: one WebSocket to one Core.
   * events: open, close(reason), error, request(msg, reply), traffic({dir, bytes})
   */
  class MooConnection extends EventTarget {
    constructor(host, port) {
      super();
      this.host = host;
      this.port = port;
      this.reqid = 0;
      this.subkey = 0;
      this.pending = new Map();
      this.bytesIn = 0;
      this.bytesOut = 0;
      this.framesIn = 0;
      this.framesOut = 0;
      this.openedAt = null;
      this.connectMs = null;
    }

    connect(timeoutMs = 6000) {
      return new Promise((resolve, reject) => {
        const t0 = now();
        let ws;
        try {
          ws = new WebSocket(`ws://${this.host}:${this.port}/api`);
        } catch (e) {
          reject(e);
          return;
        }
        ws.binaryType = "arraybuffer";
        this.ws = ws;
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { ws.close(); } catch (_) {}
          reject(new Error(`No WebSocket answer from ${this.host}:${this.port} within ${timeoutMs} ms`));
        }, timeoutMs);
        ws.onopen = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.openedAt = Date.now();
          this.connectMs = now() - t0;
          this.dispatchEvent(new CustomEvent("open"));
          resolve(this.connectMs);
        };
        ws.onerror = () => {
          this.dispatchEvent(new CustomEvent("error"));
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(`WebSocket to ${this.host}:${this.port} failed (refused, blocked by the browser, or not a Roon API port)`));
          }
        };
        ws.onclose = (ev) => {
          for (const [, p] of this.pending) p.onClose && p.onClose();
          this.pending.clear();
          this.dispatchEvent(new CustomEvent("close", { detail: { code: ev.code, reason: ev.reason } }));
        };
        ws.onmessage = (ev) => this._onMessage(ev.data);
      });
    }

    close() { try { this.ws && this.ws.close(); } catch (_) {} }

    get isOpen() { return this.ws && this.ws.readyState === WebSocket.OPEN; }

    _send(bytes) {
      this.bytesOut += bytes.length;
      this.framesOut++;
      this.ws.send(bytes);
    }

    _onMessage(data) {
      const size = data.byteLength !== undefined ? data.byteLength : data.length;
      this.bytesIn += size;
      this.framesIn++;
      let msg;
      try { msg = parseFrame(data); } catch (e) {
        console.warn(e);
        this.dispatchEvent(new CustomEvent("protocol-error", { detail: String(e) }));
        return;
      }
      const tRecv = now();
      if (msg.verb === "REQUEST") {
        const reply = (verb, name, body) => this._send(buildFrame(verb, name, msg.request_id, body));
        this.dispatchEvent(new CustomEvent("request", { detail: { msg, reply } }));
        return;
      }
      const p = this.pending.get(msg.request_id);
      if (!p) return;
      if (msg.verb === "COMPLETE") this.pending.delete(msg.request_id);
      p.onMessage(msg, tRecv);
    }

    /** Fire a request. onMessage(msg, tRecv) is called for every CONTINUE/COMPLETE. */
    request(name, body, onMessage, onClose) {
      if (!this.isOpen) throw new Error("Not connected");
      const id = String(this.reqid++);
      const tSent = now();
      this.pending.set(id, { onMessage: (m, t) => onMessage(m, t, tSent), onClose });
      this._send(buildFrame("REQUEST", name, id, body));
      return id;
    }

    /** Promise for the first reply (CONTINUE or COMPLETE). Resolves {msg, rtt}. */
    call(name, body, timeoutMs = 10000) {
      return new Promise((resolve, reject) => {
        let done = false;
        const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${name}: no reply in ${timeoutMs} ms`)); } }, timeoutMs);
        try {
          this.request(name, body, (msg, tRecv, tSent) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ msg, body: msg.body, rtt: tRecv - tSent });
          }, () => { if (!done) { done = true; clearTimeout(timer); reject(new Error(`${name}: connection closed`)); } });
        } catch (e) { done = true; clearTimeout(timer); reject(e); }
      });
    }

    /** Subscribe helper, mirrors Moo._subscribe_helper. Returns {unsubscribe}. */
    subscribe(service, what, args, cb) {
      const key = this.subkey++;
      const body = Object.assign({}, args || {}, { subscription_key: key });
      this.request(`${service}/subscribe_${what}`, body, (msg, t) => cb(msg.name, msg.body || {}, t));
      return {
        unsubscribe: () => { try { this.request(`${service}/unsubscribe_${what}`, { subscription_key: key }, () => {}); } catch (_) {} }
      };
    }
  }

  global.RoockyMoo = { MooConnection, buildFrame, parseFrame };
})(window);
