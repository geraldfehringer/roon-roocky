# Bridge profiles

The profiles live in `web/js/core.js` (`PROFILES`). Figures are published specifications or user
reports. Check them for your unit; Roon's Device Setup shows what Roon will actually send.

| Profile | PCM max | DSD | Source | Confidence |
|---|---|---|---|---|
| Ideon Audio eos / Absolute Stream | 384 kHz / 32-bit | up to DSD512 (8xDSD) | [dealer page](https://www.mimic-audio.com/products/ideon-audio-eos-stream-reference-streamer-music-server) | Dealer spec |
| Eversolo DMP-A6 Gen 2 / DMP-A8 | 384 kHz / 24-bit via Roon (hardware 768 kHz / 32-bit) | DSD512 native | [Roon community](https://community.roonlabs.com/t/roon-capping-eversolo-dmp-a6-gen-2-at-384-khz-despite-hardware-support-for-768-khz-ref-qdnq5h/295862) | Cap reported by users, not confirmed by Roon |
| Merging NADAC | 384 kHz (DXD 352.8) | DSD256 native | [Merging](https://nadac.merging.com/product/specifications) | Please verify |
| Antipodes K-series / Oladra | depends on the DAC (USB often 768 kHz) | depends on the DAC (often DSD512) | [Stereophile review](https://stereophile.com/content/antipodes-audio-k50-music-server) | Typical case |

Network load is estimated as payload × 1.08, because RAAT's framing is not public.

Corrections are welcome as pull requests with a source.
