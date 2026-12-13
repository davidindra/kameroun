# Kameroun: development plan

**Status (2026-12-13):** Phase 1 (web MVP) is complete in the devenv: svc `kameroun`,
https://david-homelab:32055 and https://kameroun.davidindra.cz (reverse proxy). The TURN server
was replaced by an own media relay over HTTPS. The end-to-end test passes (pairing, video,
push to talk, reconnection, media relay, automatic change to the relay). The tests on real
phones are in progress. Phase 2 (Android) has not started.

## Goals

- Two devices become a baby monitor: a camera and a monitor. A monitor can show more cameras,
  and a camera can send to more monitors (for example both parents).
- The start page explains the principle and has two actions: "Make this device a Kameroun"
  and "Connect to a Kameroun".
- Pairing with a QR code, no account. The devices remember the pair.
- End-to-end encryption, also against the own server. The user must feel completely safe.
- Direct connections in the LAN, automatic media relay through the server on the internet.
- Only HTTPS is necessary: no TURN server and no UDP ports (decision of David, 2026-12-13:
  a TURN server is difficult to operate on the infrastructure).
- One Docker image.
- An Android app with the same functions and better control of the camera (phase 2).
- The user interface in Czech and English.

## Non-goals

- Accounts, a cloud, recording or storage of video or sound.
- Third-party services (public STUN servers, analytics, fonts from a CDN).
- A TURN server.

## Phase 1: web MVP

### Done

- [x] Repository, language rules (ASD-STE100, Czech only in `web/src/locales/cs.json`),
      language check (git hooks, Claude Code hook, translation test).
- [x] Server (.NET 10): signaling relay with presence and limits, security headers (CSP),
      rate limits, static files with a single-page fallback.
- [x] Server tests (xUnit): signaling relay, presence, member rules, invalid input, media relay.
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
      full screen, "direct" or "server" indicator, safety code, remove a pair, connection log.
- [x] "More" menu (three dots) on the monitor and the camera: technical information (path,
      signaling, WebRTC states, candidates, round-trip time, codecs, resolution, frame rate,
      bit rates, lost packets, media relay counters, capture settings; it updates each second,
      with the connection log), safety code, remove the pairing.
- [x] Camera power saving: no monitor for 30 s stops the capture; a "hello" or a relay
      request starts it again (approximately 0.7 s in the test). "Show the preview" starts it
      for 60 s.
- [x] Monitor in the background: all sound goes through the audio context into one <audio>
      element (a media player for the browser: the sound continues with the screen off, no
      slow timers), Media Session (name of the camera, play and pause on the lock screen).
- [x] Sound alert on the monitor: RMS level of each camera each 100 ms, an alert when 1 s of
      2 s is above the threshold (sensitive -42, normal -32, loud -22 dBFS), 30 s cooldown,
      not during push to talk and in the first 5 s of a connection (automatic gain control).
      Red frame, a message, a sound, vibration, and a notification through a service worker
      when the page is hidden. The threshold shows on the level meter.
- [x] Monitor: a large animation for each state (connecting, offline, sound only with an
      equalizer that follows the sound level).
- [x] Battery of the camera on the monitor (Battery Status API: only Chromium browsers, thus
      not on iPhones), a warning at 15 % or less.
- [x] Simple user interface: the video fills the page, round controls float on it and hide
      after 5 s. Monitor: sound, push to talk, rotate the video, quality (icon shows the
      preset), full screen, keep the screen on, "More" (cameras, add a camera, torch, switch
      camera, technical information, safety code, remove the pairing). Camera: torch, switch
      camera, black screen, full screen, "More" (monitors, add a monitor, name).
- [x] Maximum resolution for each camera (1080p, 720p, 480p) in the quality menu.
- [x] Video quality: 1080p capture, presets high / normal / saver / sound only for each camera
      (monitor menu), WebRTC keeps the resolution and reduces the frame rate, bit rate
      adaptation of the media relay. Not tested yet: the adaptation on a real slow network
      (Chrome cannot throttle WebSockets in the test).
- [x] Fix: the camera preview played the microphone (echo). The preview now has only video.
- [x] Media relay instead of TURN: `/media` binary WebSocket relay on the server; WebCodecs
      video (H.264, else VP8) and sound (Opus, else PCM); end-to-end encryption with a session
      key and counter IVs; automatic change to the relay after 3 s and back to WebRTC; push to
      talk and control frames through the relay. Tests (Vitest, xUnit, end to end with
      `?server=1` and with WebRTC blocked on the monitor).
- [x] Start page in Czech and English, dark design, PWA manifest and icons (`/?app` opens the
      last mode).
- [x] End-to-end test with two headless browsers (`web/e2e/e2e.mjs`): `E2E_NO_DIRECT=1`
      blocks WebRTC on the monitor.
- [x] Dockerfile (one HTTP port) and `deploy/compose.yml`. The image build was not tested (the
      devenv has no Docker).

### In progress

- [ ] Test on real phones (Android Chrome, iOS Safari): the camera quality, the sound of the
      baby, push to talk, the torch, the black screen, the wake lock, a long night (battery,
      reconnection after a Wi-Fi change). First result: the connection was slow (cause not
      known yet; the connection log will tell), and the camera preview made an echo (fixed).
- [ ] Media relay on real networks: the delay, the quality on a mobile network, the data rate.

### Next

- [ ] GitHub repository (David makes it), CI: build, tests, language check, image to GHCR.
- [ ] Build the Docker image and deploy it (domain, reverse proxy with WebSocket). Test from a
      mobile network.
- [ ] Decide the license.

## Later (after the MVP)

- [ ] Service worker: offline start of the web client and faster load.
- [ ] Optional STUN for direct internet connections (needs UDP, thus only as an option).
- [ ] Test the sound of the monitor in the background on real phones (screen off, other app).
- [ ] Tune the thresholds of the sound alert with a real baby monitor phone.
- [ ] Rename a camera from the monitor; a local name for each pair.
- [ ] Optional confirmation on the host before a new pair is saved (protection against a
      person who photographed the QR code).

## Phase 2: Android app

The Android app is functionally equivalent to the web client and uses the same protocol
(`docs/ARCHITECTURE.md`), thus an Android camera works with a web monitor and the opposite.

- [ ] Kotlin, Jetpack Compose, the WebRTC library for Android (libwebrtc).
- [ ] The media relay protocol (MediaCodec H.264 and Opus, the same frame encryption).
- [ ] The same pairing (QR scan with CameraX/ML Kit, the same HKDF and AES-GCM), keys in the
      Android Keystore.
- [ ] Camera as a foreground service: it works with the screen off.
- [ ] Camera2/CameraX control: night mode, exposure, permanent torch, focus, zoom.
- [ ] Monitor in the background with a notification, cry alerts.
- [ ] Open `https://<site>/pair#…` links in the app (Android App Links).
- [ ] Tests of the compatibility between the web client and the app.
