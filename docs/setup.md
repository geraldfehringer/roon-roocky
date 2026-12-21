# Setup

roocky has three layers. Use as many as you need.

| Layer | Runs on | Adds |
|---|---|---|
| Web app (`web/`) | Chrome on any computer in your network | Control latency, stream soak, transport timing, zones, bridge profiles, network budget |
| Probe (`probe/`, Docker) | Any Docker host in your network | Roon discovery (UDP), port map of the Core, ICMP and TCP round trips; serves the web app on port 8686 |
| Bridge lab (`bridge-lab/`, Docker) | A Linux host on wired Ethernet | Four official Roon Bridge instances with their own LAN addresses and virtual sound cards, plus capture and bit-perfect analysis |

## Web app only

```sh
cd web
python3 -m http.server 8686
```

Open `http://localhost:8686`, enter your Core's IP, press **Connect**, then enable roocky in
Roon › Settings › Extensions. Chrome may ask to allow access to devices on your local network: allow it.
Roon 2.x serves the Extension API on port 9330.

## Probe

Linux: `docker compose up -d --build` (host networking, so multicast discovery works).

macOS: `docker compose -f docker-compose.yml -f docker-compose.mac.yml up -d --build`.
Docker Desktop has no real host networking, so the probe publishes port 8686 instead. Multicast
discovery does not pass Docker Desktop's NAT; unicast discovery, port map, ping and TCP tests do.
If other devices can't open the page, allow incoming connections for Docker in the macOS firewall.

## Bridge lab (Linux, wired Ethernet)

```sh
cp .env.example .env                       # fill in your interface, subnet and four free IPs
sudo ./bridge-lab/setup-loopback.sh --persist
docker compose -f docker-compose.yml -f docker-compose.lab.yml --profile ideon up -d --build
```

**Run one profile at a time.** `--profile` picks the bridge: `ideon`, `eversolo`, `nadac` or
`antipodes`. Without it only the probe starts. Before switching, stop the current bridge with
`docker compose -f docker-compose.yml -f docker-compose.lab.yml --profile ideon stop bridge-ideon`.
This keeps the load on your Core small and makes results easy to attribute.

The image build downloads the official Roon Bridge from Roon Labs. In Roon › Settings › Audio you'll
then see the Roon Bridge host for that profile (`roocky-ideon`, `roocky-eversolo`, `roocky-nadac` or
`roocky-antipodes`). Enable the **Loopback** device, name the zone like its host, set the limits shown on
roocky's **Bridges** tab in Device Setup, and set volume to **Fixed**.

Then on the **Signal lab** tab: make a test WAV, copy it into a folder Roon watches, play it on a lab
zone, press **Scan lab bridges** and **Capture and analyse**.

Notes: macvlan needs wired Ethernet (most Wi-Fi drivers refuse it), and the Docker host itself can't
reach the lab bridges' addresses (normal for macvlan; your Core can). Use addresses outside your
router's DHCP range.

## Development

```sh
npm test            # unit tests (analyser, network helpers, WAV generator), no dependencies needed
npm install         # dev dependencies for the end-to-end test
npm run test:e2e    # drives the UI in Chromium against a fake Roon Core
```
