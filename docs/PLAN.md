# Kameroun: development plan

**Status (2026-12-13):** Phase 1 (web MVP) is complete in the devenv: svc `kameroun`,
https://david-homelab:32055. The end-to-end test passes (pairing, video, push to talk,
reconnection, TURN relay). The tests on real phones and the first deployment are the next
work. Phase 2 (Android) has not started.

## Goals

- Two devices become a baby monitor: a camera and a monitor. A monitor can show more cameras,
  and a camera can send to more monitors (for example both parents).
- The start page explains the principle and has two actions: "Make this device a Kameroun"
  and "Connect to a Kameroun".
- Pairing with a QR code, no account. The devices remember the pair.
- End-to-end encryption, also against the own server. The user must feel completely safe.
- Direct connections in the LAN, automatic TURN relay through the internet.
- One Docker image with the TURN server.
- An Android app with the same functions and better control of the camera (phase 2).
- The user interface in Czech and English.

## Non-goals

- Accounts, a cloud, recording or storage of video or sound.
- Third-party services (public STUN servers, analytics, fonts from a CDN).

## Phase 1: web MVP

### Done

- [x] Repository, language rules (ASD-STE100, Czech only in `web/src/locales/cs.json`),
      language check (git hooks, Claude Code hook, translation test).
- [x] Server (.NET 10): signaling relay with presence and limits, `/api/ice` with temporary
      TURN credentials (coturn `use-auth-secret`), `{host}` placeholder in the ICE URLs,
      security headers (CSP), rate limits, static files with a single-page fallback.
- [x] Server tests (xUnit): relay, presence, member rules, invalid input, TURN credentials.
- [x] Cryptography: pairing room and key from the QR secret, ECDH P-256 + HKDF pair keys,
      AES-256-GCM sealed messages, safety code (four emoji). Tests (Vitest).
- [x] Pairing in both directions: the camera shows the QR code and the monitor scans it, or
      the monitor shows it (computer without a camera) and the camera scans it. The `/pair`
      page for the native camera app, an in-app scanner (BarcodeDetector, else jsQR).
      The secret is removed from the address bar at once.
- [x] Storage of the pairs and settings in IndexedDB (non-extractable keys), sync between tabs.
- [x] Camera: capture, one session for each monitor, switch camera, torch, black screen mode,
      wake lock, name of the camera (sent to the monitors), list of monitors, remove a pair.
- [x] Monitor: tiles for more cameras, automatic reconnection (presence, watchdog), sound with
      the autoplay rule, sound meter, push to talk, torch and switch camera on the camera,
      full screen, "direct" or "relay" indicator, safety code, remove a pair.
- [x] Start page in Czech and English, dark design, PWA manifest and icons (`/?app` opens the
      last mode).
- [x] End-to-end test with two headless browsers (`web/e2e/e2e.mjs`), also with a forced relay.
- [x] Dockerfile with coturn and `docker/entrypoint.sh`, `deploy/compose.yml`. The entrypoint
      and coturn options were tested in the devenv. The image build was not tested (the devenv
      has no Docker).

### In progress

- [ ] Test on real phones (Android Chrome, iOS Safari) in the LAN of the devenv: the camera
      quality, the sound of the baby, push to talk, the torch, the black screen, the wake lock,
      a long night (battery, reconnection after a Wi-Fi change).

### Next

- [ ] GitHub repository (David makes it), CI: build, tests, language check, image to GHCR.
- [ ] Build the Docker image and deploy it (domain, reverse proxy with WebSocket, UDP
      forward of 3478 and 49160-49200, `KAMEROUN_TURN_EXTERNAL_IP`). Test from a mobile network.
- [ ] TURN over TLS (`turns:` on port 443 or 5349) for networks that block UDP and
      non-standard ports.
- [ ] Decide the license.

## Later (after the MVP)

- [ ] Cry alert: a sound level threshold on the camera, a notification on the monitor (also
      with the screen off), optional vibration. (David: later.)
- [ ] Service worker: offline start of the web client and faster load.
- [ ] Quality settings: resolution and frame rate, a "sound only" mode to save battery and data.
- [ ] Stop the camera capture when no monitor is connected (save battery), start it at a hello.
- [ ] Media Session API on the monitor (controls on the lock screen), background sound tests.
- [ ] Rename a camera from the monitor; a local name for each pair.
- [ ] Optional confirmation on the host before a new pair is saved (protection against a
      person who photographed the QR code).

## Phase 2: Android app

The Android app is functionally equivalent to the web client and uses the same protocol
(`docs/ARCHITECTURE.md`), thus an Android camera works with a web monitor and the opposite.

- [ ] Kotlin, Jetpack Compose, the WebRTC library for Android (libwebrtc).
- [ ] The same pairing (QR scan with CameraX/ML Kit, the same HKDF and AES-GCM), keys in the
      Android Keystore.
- [ ] Camera as a foreground service: it works with the screen off.
- [ ] Camera2/CameraX control: night mode, exposure, permanent torch, focus, zoom.
- [ ] Monitor in the background with a notification, cry alerts.
- [ ] Open `https://<site>/pair#…` links in the app (Android App Links).
- [ ] Tests of the compatibility between the web client and the app.
