# Kameroun

A baby monitor from the phones you already have. One device stays next to the baby and is the
camera. A second phone or a computer is the monitor: it shows the video, plays the sound, and
the parent can talk to the baby.

- **No account.** The user pairs the devices with a QR code. The devices remember the pair and
  connect automatically the next time.
- **End-to-end encrypted.** The video and the sound go directly between the devices (WebRTC).
  If a direct connection is not possible, the camera encrypts the frames itself and the
  server forwards them. The server cannot see or hear the content. See
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **Only HTTPS.** In the same network, the devices connect directly. Through the internet,
  the media goes through the media relay of the server, on the same HTTPS port. No TURN
  server and no UDP ports are necessary.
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

The image contains the web client and the server (signaling and media relay).

```bash
docker build -t kameroun .
docker run -d --name kameroun -p 127.0.0.1:8080:8080 -e KAMEROUN_TRUST_PROXY=true kameroun
```

See [deploy/compose.yml](deploy/compose.yml) for Docker Compose.

Requirements:

- **HTTPS.** Browsers give the camera and the microphone only to a secure site. Put a reverse
  proxy with TLS in front of port 8080. The proxy must forward WebSocket connections (`/ws`
  and `/media`).
- **Bandwidth.** A monitor that uses the media relay gets a maximum of 3 Mbit/s ("high"),
  1.5 Mbit/s ("normal", the default) or 0.5 Mbit/s ("saver") through the server, with 1080p
  video and Opus sound. On a slow connection the bit rate goes down automatically. The server
  sends the same data to the monitor that it receives from the camera.

### Configuration

| variable | default | meaning |
|---|---|---|
| `ASPNETCORE_URLS` | `http://0.0.0.0:8080` | the address of the web server |
| `KAMEROUN_TRUST_PROXY` | `false` | trust `X-Forwarded-*` headers (for the limits for each IP address) |

## Development

Requirements: .NET SDK 10 and Node.js 24.

```bash
cd web && npm ci && npm run build && cd ..   # the web client into src/Kameroun/wwwroot
dotnet run --project src/Kameroun            # the server
dotnet test                                  # server tests
cd web && npm test                           # crypto, media frame and translation tests
cd web && node e2e/e2e.mjs https://localhost:32055   # end-to-end test (two browsers)
```

In the devenv, the svc project `kameroun` starts everything: `svc up kameroun`
(https://david-homelab:32055, also https://kameroun.davidindra.cz through a reverse proxy).

## Repository

| path | content |
|---|---|
| `src/Kameroun/` | ASP.NET Core server: signaling (`Signaling/`), media relay (`Relay/`) |
| `tests/Kameroun.Tests/` | xUnit tests of the server |
| `web/src/` | the web client (TypeScript); `locales/cs.json` is the Czech translation |
| `web/e2e/` | the end-to-end test and the icon generator (Puppeteer) |
| `Dockerfile`, `deploy/` | the image and an example deployment |
| `docs/` | the architecture and the plan |
| `tools/`, `.githooks/` | the language check |
