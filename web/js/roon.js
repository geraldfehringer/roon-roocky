/* roocky — Roon Core session: registration, zone/output state, browse helper. */
(function (global) {
  "use strict";
  const { MooConnection } = global.RoockyMoo;

  const TRANSPORT = "com.roonlabs.transport:2";
  const BROWSE = "com.roonlabs.browse:1";
  const STORE_KEY = "roocky.roonstate";

  const EXTENSION = {
    extension_id: "com.roocky.rock-tester",
    display_name: "roocky",
    display_version: "1.0.0",
    publisher: "gerihifi",
    email: "roocky@localhost",
    website: "https://github.com/geraldfehringer/roon-roocky"
  };

  function loadState() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (_) { return {}; } }
  function saveState(s) { try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch (_) {} }

  /**
   * RoonSession events (CustomEvent detail):
   *  state {phase, text}         phases: idle, connecting, awaiting-approval, ready, closed, error
   *  zones {zones, change}       any zone change (change = raw "Changed" body or null)
   *  seek  {zone_id, seek_position, queue_time_remaining, t}
   *  outputs {outputs, change}
   *  log {level, text}
   */
  class RoonSession extends EventTarget {
    constructor() {
      super();
      this.conn = null;
      this.core = null;
      this.zones = {};
      this.outputs = {};
      this.phase = "idle";
      this.statusSubs = [];
      this.statusMessage = "Idle";
      this.statusError = false;
    }

    emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
    log(level, text) { this.emit("log", { level, text, t: Date.now() }); }
    setPhase(phase, text) { this.phase = phase; this.emit("state", { phase, text }); }

    /** Push a status line into Roon > Settings > Extensions (com.roonlabs.status:1). */
    setStatus(message, isError) {
      this.statusMessage = message; this.statusError = !!isError;
      for (const reply of this.statusSubs) {
        try { reply("CONTINUE", "Changed", { message, is_error: !!isError }); } catch (_) {}
      }
    }

    async connect(host, port) {
      this.disconnect();
      this.setPhase("connecting", `Opening ws://${host}:${port}/api`);
      const conn = new MooConnection(host, port);
      this.conn = conn;
      conn.addEventListener("request", (ev) => this._onCoreRequest(ev.detail));
      conn.addEventListener("close", (ev) => {
        if (this.conn !== conn || !conn.openedAt) return; // never opened: connect() reports the failure
        this.log("warn", `Connection closed (code ${ev.detail.code})`);
        this.setPhase("closed", "Connection to the Core closed");
      });
      conn.addEventListener("protocol-error", (ev) => this.log("error", ev.detail));
      const connectMs = await conn.connect();
      this.log("info", `WebSocket open in ${connectMs.toFixed(1)} ms`);

      const info = await conn.call("com.roonlabs.registry:1/info");
      this.coreInfo = info.body;
      this.log("info", `Core: ${info.body.display_name} (${info.body.display_version}), registry RTT ${info.rtt.toFixed(1)} ms`);

      const st = loadState();
      const reg = Object.assign({}, EXTENSION, {
        required_services: [TRANSPORT],
        optional_services: [BROWSE],
        provided_services: ["com.roonlabs.ping:1", "com.roonlabs.status:1"]
      });
      if (st.tokens && st.tokens[info.body.core_id]) reg.token = st.tokens[info.body.core_id];

      this.setPhase("awaiting-approval", "Waiting for approval: open Roon > Settings > Extensions and click Enable next to roocky");
      return new Promise((resolve, reject) => {
        conn.request("com.roonlabs.registry:1/register", reg, (msg) => {
          if (msg.name === "Registered") {
            const s = loadState();
            s.tokens = s.tokens || {};
            s.tokens[msg.body.core_id] = msg.body.token;
            saveState(s);
            this.core = msg.body;
            this.setPhase("ready", `Paired with ${msg.body.display_name}`);
            this._subscribe();
            resolve({ connectMs, core: msg.body, registryRtt: info.rtt });
          } else {
            this.log("warn", `Registration answer: ${msg.name}`);
            if (msg.verb === "COMPLETE") reject(new Error(`Registration refused: ${msg.name}`));
          }
        }, () => reject(new Error("Connection closed during registration")));
      });
    }

    disconnect() {
      if (this.conn) { const c = this.conn; this.conn = null; c.close(); }
      this.zones = {}; this.outputs = {}; this.statusSubs = [];
      if (this.phase !== "idle") this.setPhase("idle", "Disconnected");
    }

    _onCoreRequest({ msg, reply }) {
      const full = `${msg.service}/${msg.name}`;
      if (msg.service === "com.roonlabs.ping:1" && msg.name === "ping") {
        reply("COMPLETE", "Success");
      } else if (msg.service === "com.roonlabs.status:1" && msg.name === "subscribe_status") {
        reply("CONTINUE", "Subscribed", { message: this.statusMessage, is_error: this.statusError });
        this.statusSubs.push(reply);
      } else if (msg.service === "com.roonlabs.status:1" && msg.name === "unsubscribe_status") {
        this.statusSubs = [];
        reply("COMPLETE", "Unsubscribed");
      } else if (msg.service === "com.roonlabs.status:1" && msg.name === "get_status") {
        reply("COMPLETE", "Success", { message: this.statusMessage, is_error: this.statusError });
      } else {
        reply("COMPLETE", "InvalidRequest", { error: `unknown request: ${full}` });
      }
    }

    _subscribe() {
      const conn = this.conn;
      conn.subscribe(TRANSPORT, "zones", {}, (name, body, t) => {
        if (name === "Subscribed") {
          this.zones = {};
          (body.zones || []).forEach((z) => (this.zones[z.zone_id] = z));
          this.emit("zones", { zones: this.zones, change: null, t });
          return;
        }
        if (name !== "Changed") return;
        (body.zones_removed || []).forEach((id) => delete this.zones[id]);
        (body.zones_added || []).forEach((z) => (this.zones[z.zone_id] = z));
        (body.zones_changed || []).forEach((z) => (this.zones[z.zone_id] = z));
        (body.zones_seek_changed || []).forEach((s) => {
          const z = this.zones[s.zone_id];
          if (z) {
            if (z.now_playing) z.now_playing.seek_position = s.seek_position;
            z.queue_time_remaining = s.queue_time_remaining;
          }
          this.emit("seek", { zone_id: s.zone_id, seek_position: s.seek_position, queue_time_remaining: s.queue_time_remaining, t });
        });
        if (body.zones_removed || body.zones_added || body.zones_changed) this.emit("zones", { zones: this.zones, change: body, t });
      });
      conn.subscribe(TRANSPORT, "outputs", {}, (name, body, t) => {
        if (name === "Subscribed") {
          this.outputs = {};
          (body.outputs || []).forEach((o) => (this.outputs[o.output_id] = o));
          this.emit("outputs", { outputs: this.outputs, change: null, t });
          return;
        }
        if (name !== "Changed") return;
        (body.outputs_removed || []).forEach((id) => delete this.outputs[id]);
        (body.outputs_added || []).forEach((o) => (this.outputs[o.output_id] = o));
        (body.outputs_changed || []).forEach((o) => (this.outputs[o.output_id] = o));
        this.emit("outputs", { outputs: this.outputs, change: body, t });
      });
    }

    /** Round-trip probe: registry info. Light for the Core, answered by its API thread. */
    async ping() {
      const r = await this.conn.call("com.roonlabs.registry:1/info", undefined, 5000);
      return r.rtt;
    }

    control(zoneId, control) { return this.conn.call(`${TRANSPORT}/control`, { zone_or_output_id: zoneId, control }); }
    seek(zoneId, how, seconds) { return this.conn.call(`${TRANSPORT}/seek`, { zone_or_output_id: zoneId, how, seconds }); }

    /** Search the library with the Browse API and press "Play Now" on the first track hit. */
    async playSearch(zoneId, query) {
      const call = async (name, body) => {
        const r = await this.conn.call(`${BROWSE}/${name}`, body, 15000);
        if (r.msg.name !== "Success") throw new Error(`browse/${name}: ${r.msg.name} ${JSON.stringify(r.body || {})}`);
        return r.body;
      };
      const hierarchy = "search";
      const msk = "roocky";
      const browse = (o) => call("browse", Object.assign({ hierarchy, multi_session_key: msk, zone_or_output_id: zoneId }, o));
      const load = async (level) => (await call("load", { hierarchy, multi_session_key: msk, level, offset: 0, count: 100 })).items || [];

      let r = await browse({ pop_all: true, input: query });
      let items = await load(r.list ? r.list.level : 0);
      // Prefer a "Tracks" category; else take the first browsable thing.
      let tracksCat = items.find((i) => /^tracks$/i.test(i.title));
      if (tracksCat) {
        r = await browse({ item_key: tracksCat.item_key });
        items = await load(r.list.level);
      }
      const track = items.find((i) => i.hint === "action_list" || i.hint === "list");
      if (!track) throw new Error(`No track found in Roon for "${query}". Is the test file in your library?`);
      let current = track;
      for (let depth = 0; depth < 4; depth++) {
        r = await browse({ item_key: current.item_key });
        if (r.action !== "list") return { ok: true, action: r.action, title: track.title };
        items = await load(r.list.level);
        const play = items.find((i) => /^play now$/i.test(i.title)) || items.find((i) => i.hint === "action") || items.find((i) => i.hint === "action_list");
        if (!play) throw new Error("Could not find a Play Now action");
        if (play.hint === "action") {
          const fin = await browse({ item_key: play.item_key });
          return { ok: true, action: fin.action, title: track.title };
        }
        current = play;
      }
      throw new Error("Browse path too deep while looking for Play Now");
    }

    zoneList() { return Object.values(this.zones).sort((a, b) => a.display_name.localeCompare(b.display_name)); }
    outputList() { return Object.values(this.outputs).sort((a, b) => a.display_name.localeCompare(b.display_name)); }
  }

  global.RoockyRoon = { RoonSession, EXTENSION, TRANSPORT };
})(window);
