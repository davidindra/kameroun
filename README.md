# Kameroun

A baby monitor from the phones you already have. One device stays next to the baby and is the
camera. A second phone or a computer is the monitor: it shows the video, plays the sound, and
the parent can talk to the baby.

- **No account.** The user pairs the devices with a QR code. The devices remember the pair and
  connect automatically the next time.
- **End-to-end encrypted.** The video and the sound go directly between the devices (WebRTC).
  If a direct connection is not possible, a TURN relay forwards the encrypted packets. The
  server cannot see or hear the content. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **Local first.** In the same network, the devices connect directly. Through the internet,
  the embedded TURN server makes the connection without more configuration.
- **For the night.** A dark user interface, a black screen mode on the camera, a sound meter,
  push to talk, and the torch of the camera phone, which the monitor can switch on.
- **User interface in Czech and English.**

The status and the plan are in [docs/PLAN.md](docs/PLAN.md). The rules for the development
are in [CLAUDE.md](CLAUDE.md).

## Use

1. Open the site on the phone next to the baby and select **Make this device a Kameroun**.
   The phone shows a QR code.
2. Scan the QR code with the camera app of the second phone. The link opens Kameroun and
   pairs the devices. Both devices show the same safety code (four emoji).
3. On a computer without a camera, select **Connect to a Kameroun** → **Show a QR code for
   the camera**, and scan that code with the camera phone.

Connect the camera phone to a charger and keep Kameroun open on it. Add Kameroun to the home
screen: the installed app opens the last mode at once.

## Run with Docker

The image contains the web client, the server and coturn.

```bash
docker build -t kameroun .
docker run -d --name kameroun --network host -v ./data:/data \
  -e KAMEROUN_TRUST_PROXY=true -e KAMEROUN_TURN_EXTERNAL_IP=203.0.113.10 kameroun
```

See [deploy/compose.yml](deploy/compose.yml) for Docker Compose.

Requirements:

- **HTTPS.** Browsers give the camera and the microphone only to a secure site. Put a reverse
  proxy with TLS in front of port 8080. The proxy must forward WebSocket connections (`/ws`).
- **TURN ports.** Open (forward) UDP and TCP 3478 and the UDP relay range 49160-49200 to the
  host. Use host networking: Docker port mapping of a large UDP range is slow.
- **External IP.** If the host is behind NAT, set `KAMEROUN_TURN_EXTERNAL_IP` to the public
  IP address.

### Configuration

| variable | default | meaning |
|---|---|---|
| `ASPNETCORE_URLS` | `http://0.0.0.0:8080` | the address of the web server |
| `KAMEROUN_TRUST_PROXY` | `false` | trust `X-Forwarded-*` headers (for the rate limits) |
| `KAMEROUN_TURN` | `embedded` | `embedded` (start coturn), `external` (use `KAMEROUN_TURN_URLS`), `off` |
| `KAMEROUN_TURN_SECRET` | random, kept in `/data/turn-secret` | the shared secret of the server and coturn |
| `KAMEROUN_TURN_URLS` | `turn:{host}:3478?transport=udp,turn:{host}:3478?transport=tcp` | TURN URLs for the clients; `{host}` is the host name of the request |
| `KAMEROUN_STUN_URLS` | `stun:{host}:3478` | STUN URLs for the clients |
| `KAMEROUN_TURN_TTL_HOURS` | `48` | how long the TURN credentials stay valid |
| `KAMEROUN_TURN_PORT` | `3478` | the port of coturn |
| `KAMEROUN_TURN_MIN_PORT`, `KAMEROUN_TURN_MAX_PORT` | `49160`, `49200` | the UDP relay range |
| `KAMEROUN_TURN_EXTERNAL_IP` | | the public IP address of coturn (behind NAT) |
| `KAMEROUN_TURN_REALM` | `kameroun` | the TURN realm |
| `KAMEROUN_TURN_ALLOW_PRIVATE_PEERS` | `false` | let the relay send to private networks (see below) |

The relay refuses private networks by default, because each visitor can get TURN credentials.
If the camera and the TURN server are in the same LAN and the router does not support
hairpin NAT, a connection from the internet can fail. Then set
`KAMEROUN_TURN_ALLOW_PRIVATE_PEERS=true`, but only if nothing in the LAN depends on UDP
access control.

## Development

Requirements: .NET SDK 10, Node.js 24, coturn (only for relay tests).

```bash
cd web && npm ci && npm run build && cd ..   # the web client into src/Kameroun/wwwroot
dotnet run --project src/Kameroun            # the server
dotnet test                                  # server tests
cd web && npm test                           # crypto and translation tests
cd web && node e2e/e2e.mjs https://localhost:32055   # end-to-end test (two browsers)
```

In the devenv, the svc project `kameroun` starts everything: `svc up kameroun`
(https://david-homelab:32055, TURN over TCP on 32056).

## Repository

| path | content |
|---|---|
| `src/Kameroun/` | ASP.NET Core server: signaling (`Signaling/`), ICE servers (`Ice/`) |
| `tests/Kameroun.Tests/` | xUnit tests of the server |
| `web/src/` | the web client (TypeScript); `locales/cs.json` is the Czech translation |
| `web/e2e/` | the end-to-end test and the icon generator (Puppeteer) |
| `docker/`, `Dockerfile`, `deploy/` | the image and an example deployment |
| `docs/` | the architecture and the plan |
| `tools/`, `.githooks/` | the language check |
