# roocky

A test bench for your **Roon Core** (ROCK or Roon Server). roocky connects through the official
Roon Extension API and checks how well your Core streams to its endpoints: control latency,
playback stability (stalls, rebuffers, dropouts), transport response, network discovery and,
with the optional bridge lab, bit-perfect delivery.

By **gerihifi**.

## Quick start

You need Docker, on a machine in the same network as your Roon Core.

```sh
git clone https://github.com/geraldfehringer/roon-roocky.git
cd roon-roocky

# Linux
docker compose up -d --build
# macOS (Docker Desktop)
docker compose -f docker-compose.yml -f docker-compose.mac.yml up -d --build
```

Open `http://<that machine>:8686` in Chrome. Enter your Core's IP address and press **Connect**.
Then in Roon, go to **Settings › Extensions** and click **Enable** next to roocky.

No Docker? Serve the `web/` folder with any static web server (for example `python3 -m http.server 8686`
inside `web/`). Everything except the network and bridge-lab tests works that way.

More: [setup](docs/setup.md) · [how it works](docs/architecture.md) · [bridge profiles](docs/bridge-profiles.md) · [security & Roon terms](docs/security.md)

## Disclaimer

roocky is an independent hobby project. It is **not affiliated with, endorsed by or supported by Roon Labs**
or by any of the hardware makers it mentions. "Roon", "ROCK" and "RAAT" are trademarks of their owners.

roocky is provided **"as is", without warranty of any kind**. Use it at your own risk. The authors are
**not liable** for any damage, data loss, disturbed listening sessions, network problems or other
consequences of using it. Some tests control playback on the zone you pick (pause, play, seek), and the
bridge lab changes your Docker host's sound setup. Only run tests you understand, on equipment you own.

Device figures in roocky come from published specifications and user reports. They may be wrong or
out of date: always check your own device and Roon's Device Setup.

## License

[MIT](LICENSE) © 2026 gerihifi
