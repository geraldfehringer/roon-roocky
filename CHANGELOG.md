# Changelog

## Unreleased

- Transport test: Stop button; a stopped or failed run always resumes the zone and never
  leaves the controls locked.
- Bridges tab and bridge lab run one profile at a time (`--profile <name>`); nothing starts all four.
- Demo mode is fully offline: the real probe refuses requests while the demo runs, and probe
  detection can no longer replace the demo probe.
- docs: add security, account and Roon terms notes (docs/security.md).

## 1.0.0

First public version: web app (control latency, stream soak, transport, bridge profiles, report,
demo mode), probe (discovery, port map, ping, TCP RTT, loopback capture and analysis), bridge lab,
macOS compose override, unit and end-to-end tests.
