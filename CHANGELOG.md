# Changelog

## Unreleased

- Hardening for the public repo: the probe API refuses cross-origin and non-JSON requests (no
  CORS wildcard), stricter static-file path check, fonts bundled locally so roocky makes no
  outside requests.
- Transport test: Stop button; a stopped or failed run always resumes the zone and never
  leaves the controls locked.
- Network tab: read-only **ROCK OS health** panel (system, temperature, storage, Roon OS network
  check, outage windows and a 24 h gateway-ping strip from the ROCK's own network history).
- Bridges tab and bridge lab run one profile at a time (`--profile <name>`); nothing starts all four.
- Demo mode is fully offline: the real probe refuses requests while the demo runs, and probe
  detection can no longer replace the demo probe.
- docs: add security, account and Roon terms notes (docs/security.md).

## 1.0.0

First public version: web app (control latency, stream soak, transport, bridge profiles, report,
demo mode), probe (discovery, port map, ping, TCP RTT, loopback capture and analysis), bridge lab,
macOS compose override, unit and end-to-end tests.
