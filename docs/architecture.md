# How roocky works

## Web app (`web/`)

Plain HTML, CSS and JavaScript, no build step. `js/moo.js` implements Roon's MOO/1 protocol over a
WebSocket (`ws://<core>:9330/api`), following the open-source
[node-roon-api](https://github.com/RoonLabs/node-roon-api). roocky registers as an extension, provides
the ping and status services (status shows in Roon › Settings › Extensions), and subscribes to zones
and outputs of `com.roonlabs.transport:2`.

| Test | What is measured | Notes |
|---|---|---|
| Control latency | Round trip of `registry:1/info` requests | Network plus the Core's API thread. Not audio latency. |
| Stream soak | Position updates per zone (about one per second while playing) | Stall: a playing zone doesn't advance for longer than the threshold. Rebuffer: loading mid-track. Dropout: zone or output disappears. Whole-second resolution. |
| Transport | Pause, play and seek: command acknowledgement, state change, time until position moves again | Controls the chosen zone. |
| Signal lab | Plays a generated test tone through the Browse API | Left 1000 Hz, right 1500 Hz, −6.02 dBFS, 24-bit, periodic, so captures can be aligned sample by sample. |
| Demo | Generated data | Clearly labelled; never mixed with measurements. |

## Probe (`probe/src/`)

Node.js, no runtime dependencies.

- `net.mjs`: Roon's SOOD discovery on UDP 9003 sent three ways (multicast 239.255.90.90, broadcast,
  unicast) on separate sockets, so each answer shows which path works. TCP port map, TCP connect RTT, ICMP ping.
  Only private IPv4 targets are accepted.
- `capture.mjs`: reads what Roon Bridge is playing into an ALSA loopback card from `/proc/asound`, then records
  the other end with `arecord` at exactly that format.
- `analyze.mjs`: decodes PCM, DoP or native DSD. For the roocky tone: bit-perfect comparison with re-locking after
  breaks, discontinuity search, channel order, silence gaps. For other audio: gaps only.
- `rockos.mjs`: read-only client for the Roon OS web interface (port 80). Fetches five status GET
  endpoints from a fixed allowlist, one at a time with a 10 s cache, and summarises them: system and
  versions, CPU temperature, storage, the Roon OS network check, and outage windows (minutes where every
  gateway ping from the ROCK was lost) from its minute-by-minute network history. See `docs/security.md`.

## Bridge lab (`bridge-lab/`)

RAAT is closed, and Roon Ready devices run Roon's certified SDK on their own hardware and firmware.
Nothing outside those devices can clone them. A lab bridge is the official Roon Bridge, configured to
the same formats and limits, so it puts the same load on your Core and network. It can't show problems
in a maker's firmware, USB stage, clock or DAC.
