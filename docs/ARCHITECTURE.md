# Kameroun: architecture and security

## Parts

```
  camera (browser)                                               monitor (browser)
  ┌──────────────┐   1. WebRTC media, DTLS-SRTP (direct, same LAN)   ┌──────────────┐
  │ getUserMedia │◄─────────────────────────────────────────────────►│ video, sound │
  │ CameraStation│                                                   │MonitorStation│
  │ CameraRelay  │   2. else: frames encoded with WebCodecs and      │ MonitorRelay │
  └──────┬───────┘      encrypted with a session key (AES-GCM)       └──────┬───────┘
         │                                                                  │
         │ sealed signaling messages (AES-GCM, pair key)  + relay frames    │
         └──────────────► Kameroun server (ASP.NET Core, HTTPS) ◄───────────┘
                          ├─ /ws      signaling relay, memory only
                          ├─ /media   media relay, binary frames, memory only
                          └─ /        the web client (static files)
```

- **Web client** (`web/`): TypeScript without a framework, built with Vite. It is a
  single-page application with four pages: `/` (start page), `/camera`, `/monitor` and
  `/pair` (the page that a scanned QR code opens).
- **Server** (`src/Kameroun/`): ASP.NET Core on .NET 10. It has no database. It relays
  opaque messages and frames between the members of a channel.
- There is no STUN or TURN server. The site needs only HTTPS (one port behind a reverse proxy).

## Pairing

The host is the device that shows the QR code. The guest is the device that scans it.
Usually the camera is the host. A computer without a camera can be the host as a monitor.

1. The host makes a random 32-byte secret and a temporary ECDH P-256 key pair.
2. The QR code contains `https://<site>/pair#k=<secret>&r=<c|m>`. `r` is the role of the
   host. The browser does not send the fragment (`#…`) to the server.
3. Both devices calculate from the secret with HKDF-SHA-256:
   - the pairing room: `HKDF(secret, info="kameroun/v1/pairing-room")`, 128 bits;
   - the pairing key: `HKDF(secret, info="kameroun/v1/pairing-key")`, AES-256-GCM.
4. In the pairing room, all messages are sealed with the pairing key:
   - guest → host: `join {id, pub, name}` (again every 2 s until an answer arrives);
   - host → guest: `accept {id, pub, name, to}`;
   - guest → host: `done {id, to}`.
5. Both devices calculate the pair keys:
   `ikm = ECDH(own private key, peer public key) ‖ sorted(public key A, public key B)`,
   `salt = secret`, and with HKDF:
   - the pair key (`info=".../pair-key"`, AES-256-GCM, not extractable);
   - the channel (`info=".../pair-channel"`, 128 bits, base64url);
   - the safety code (`info=".../safety-code"`, 24 bits, four emoji from a list of 64).
6. Both devices save the pair in IndexedDB. The host makes a new QR code after each pairing
   and after 10 minutes.

Why ECDH and the secret together: a person who only saw the QR code (for example on a photo)
cannot calculate the pair key, because the person does not have the private keys. The server
cannot put itself between the devices, because it does not know the secret and cannot read
or change the sealed `join` and `accept` messages.

## Signaling

The WebSocket protocol on `/ws` (JSON text messages):

| from | message | meaning |
|---|---|---|
| client | `{"t":"sub","ch":[…]}` | subscribe to channels |
| client | `{"t":"unsub","ch":[…]}` | remove subscriptions |
| client | `{"t":"pub","ch":"…","d":"…"}` | send `d` to the other members of the channel |
| client | `{"t":"ping"}` | the server answers `{"t":"pong"}` |
| server | `{"t":"msg","ch":"…","d":"…"}` | a message from a different member |
| server | `{"t":"presence","ch":"…","n":1}` | the number of the other members |
| server | `{"t":"full","ch":"…"}` | the channel has too many members |

Limits: 64 KiB for each message, 100 messages each second, 64 channels for each connection,
8 members for each channel, 32 connections (`/ws` and `/media` together) for each IP address,
120 new connections each minute for each IP address. A client that breaks a limit or sends a
message that is not valid loses the connection.

Each pair has one channel. The data `d` is `base64url(iv ‖ AES-GCM(pair key, json))`. The
additional data of AES-GCM is the channel identifier. The JSON (the "envelope") contains
`k` (kind), `f` (sender device), `m` (random message identifier) and the fields of the kind.

| kind | from | fields | meaning |
|---|---|---|---|
| `hello` | monitor | `sid`, `name`, `quality`, `height` | start a new session |
| `offer` | camera | `sid`, `sdp`, `name` | the SDP offer of the camera |
| `answer` | monitor | `sid`, `sdp` | the SDP answer |
| `ice` | both | `sid`, `c` | one ICE candidate |
| `relay` | monitor | `sid`, `video[]`, `audio[]`, `talk[]`, `quality`, `height` | use the media relay; the codecs that the monitor can decode (and encode for talk) |
| `relay-ready` | camera | `sid`, `key`, `video`, `audio`, `talk` | the selected codecs and the session key of the media relay |
| `relay-fail` | camera | `sid`, `reason` | the camera cannot use the media relay (no common codec) |
| `relay-stop` | monitor | `sid` | WebRTC works now; stop the media relay |
| `bye` | both | `sid` | the session ends |
| `meta` | camera | `name` | the camera has a new name |
| `unpair` | both | | the other device removed the pair |

## Sessions

- The monitor starts each session. It sends `hello` with a new `sid` when the camera comes
  online (presence 0 → 1), or when nothing works after 20 s.
- The camera closes the old session of the monitor and sends an offer. It sends the video
  (`sendonly`) and the sound (`sendrecv`, the monitor can send the voice of the parent on it).
- WebRTC has no STUN or TURN server. Thus it connects only when the devices can reach each
  other directly: in the same network, or with IPv6 without a firewall.
- If WebRTC is not connected 3 s after the offer (8 s after the hello if no offer arrives),
  or it failed, the monitor sends `relay`. The time starts at the offer, because the camera
  can need some seconds to start the capture. The camera
  answers with `relay-ready`, and both devices open a WebSocket to `/media?ch=<channel>`.
  If WebRTC connects later, the monitor sends `relay-stop` and uses WebRTC.
- "Push to talk" with WebRTC: the monitor sets its audio transceiver to `sendrecv`, puts a
  clone of the microphone track on it with `replaceTrack()` and switches `enabled` on and off.
  Thus there is no new negotiation.
- A negotiated data channel `control` (id 0) carries the state of the camera (torch, more
  cameras, talk, battery) and the commands of the monitor (torch, switch camera, talk). With the media
  relay, the same messages go in control frames. When its relay socket opens, the monitor
  sends `get-state`, because the camera can send the state before that socket is open.
- A session that works continues without the signaling server. Presence 0 only shows that the
  camera is offline when there is no working session.
- The camera can have sessions with more monitors. A monitor can show more cameras.

## Video quality

The monitor selects a quality preset for each camera ("More" > "Video quality"). It sends
the preset in `hello`, in `relay` and, after a change, in a control message `quality`.

| preset | frame rate | WebRTC maximum | relay maximum |
|---|---|---|---|
| `high` | 30 | 6 Mbit/s | 3 Mbit/s |
| `normal` (default) | 20 | 2.5 Mbit/s | 1.5 Mbit/s |
| `saver` | 8 | 0.6 Mbit/s | 0.5 Mbit/s |
| `audio` | no video | | |

The monitor also selects a maximum resolution for each camera: 1080p (default), 720p or
480p (the short side of the image). It sends it as `height` with the preset. WebRTC uses
`scaleResolutionDownBy`; the relay encoder scales the image (the lowest value of all
monitors on the relay).

The camera captures 1080p if the camera can do it. All presets with video keep this
resolution (decision of David, 2026-12-13): a lower quality and a slow network reduce the
frame rate and the bit rate. WebRTC gets `degradationPreference: "maintain-resolution"`,
`maxBitrate` and `maxFramerate`, and adapts the bit rate itself. With `audio`, the camera
stops the video encoding (WebRTC: `active: false`).

## Media relay

The media relay replaces a TURN server. It needs only the HTTPS port of the site.

- **Server** (`Relay/MediaRelay.cs`): a binary WebSocket at `/media?ch=<channel>`. It sends
  each frame to the other members of the channel (4 members maximum). It keeps nothing.
  Limits: 512 KiB for each frame, 1.5 MB/s for each connection (token bucket), 96 frames in
  the queue of a receiver. A frame over a limit is dropped, not queued.
- **Video** (`video-codec.ts`): the camera draws the camera image into a canvas and encodes
  it with WebCodecs: H.264 baseline level 4.0 in Annex B format, else VP8, a key frame each
  4 s. The monitor decodes it into a canvas. The camera uses one encoder for all monitors on
  the relay, with the lowest target of these monitors.
- **Bit rate adaptation** (`quality.ts`): each second, the camera examines each monitor on the
  relay. Dropped frames, a send buffer with more than 0.5 s of data, or key frame requests of
  the monitor decrease the bit rate by 30 %. After 3 s without problems, the bit rate
  increases by 15 %, up to the maximum of the quality preset. The frame rate goes down first.
  The resolution stays 1080p down to 300 kbit/s.
- **Sound** (`audio-codec.ts`): mono, 48 kHz. Opus at 32 kbit/s (WebCodecs), else 16-bit PCM
  at 16 kHz. Chrome gives the samples directly (MediaStreamTrackProcessor); other browsers use
  an AudioWorklet. The monitor plays the sound through an AudioWorklet with a jitter buffer
  of 120 ms (400 ms maximum).
- **Encryption** (`media-frames.ts`): the camera makes a random AES-256-GCM session key and
  sends it in the sealed `relay-ready` message. Frame: `iv (12) ‖ AES-GCM(kind ‖ timestamp ‖
  data)`. The IV is the direction (1 byte) and a 64-bit counter, thus an IV is never used two
  times. The additional data is `kameroun/v1/media|<channel>|<sid>`. The receiver refuses a
  frame with an old counter, a different direction or a different session.
- **Lost frames**: if the send buffer of the camera is full, the camera drops the frame and
  sends no delta frames before the next key frame. If the counter on the monitor has a gap,
  the monitor asks for a key frame (control frame `key`).
- **Echo**: the monitor plays no sound from the camera while the parent talks.

## Camera power saving

The camera stops the capture (camera, microphone, encoders) when no monitor had a working
session for 30 s and the camera has pairs. A session counts when WebRTC is not closed or
failed, or when the relay runs and the monitor is at the signaling server. A `hello` or a
`relay` message starts the capture again before the camera answers. The page keeps the
screen on, because a browser does not give the camera to a hidden page.

## Monitor sound and sound alert

- The video elements are always muted. The sound of each camera (WebRTC or relay) goes
  through the audio context: a gain (0 when the sound is off or the parent talks) and then
  a `MediaStreamAudioDestinationNode`, which one hidden `<audio>` element plays. For the
  browser the page is then a media player: the sound continues when the screen is off, and
  the timers of the page are not slowed down. The Media Session API shows the name of the
  camera on the lock screen; play and pause turn the sound on and off.
- The sound alert (`sound-alert.ts`) runs on the monitor, thus it works the same with WebRTC
  and with the relay. Each 100 ms it calculates the RMS level of each camera that is live. If
  10 of the last 20 samples are above the threshold, it alerts: a red frame, a message, a
  short sound, vibration, and a system notification if the page is hidden. The service worker
  (`public/sw.js`) is necessary for notifications on Android; it does not cache files.

## Security

- **Media with WebRTC**: DTLS-SRTP. The DTLS fingerprints are in the SDP, and the SDP is in
  sealed messages. Thus nobody without the pair key can put itself between the devices, also
  not the server.
- **Media through the relay**: AES-256-GCM with a session key that only the two devices know
  (it goes in a sealed message). The server sees the size and the time of the frames.
- **Signaling**: AES-256-GCM with a random 96-bit IV. The server sees only the channel
  identifiers, the size and the time of the messages, and the IP addresses of the clients.
- **Replay**: the server can send an old signaling message again. The devices ignore a known
  message identifier, and they ignore SDP, ICE and relay messages for a different `sid`. An old
  `hello` can close a session; the monitor then starts a new one. The server can always stop
  the service, thus this is not a new risk. Relay frames have a counter (see above).
- **Keys at rest**: the pair keys are non-extractable `CryptoKey` objects in IndexedDB. A script
  on the same origin can use them, but it cannot read them.
- **Web page**: a strict Content Security Policy (`default-src 'self'`, no inline scripts),
  `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`. `/ws` and `/media` refuse other
  origins.
- **Abuse of the relay**: each visitor can open a relay channel. The limits for each IP
  address and each connection (see above) limit the cost. The relay forwards only between
  WebSockets of the site; it cannot send data to other hosts.
- **What the operator of the server can know**: the IP addresses of the devices, when they
  are online, how many devices use the same channel, and the data rate of the relay. The
  operator cannot see or hear the content.

## Known limits

- A browser stops the camera when the screen is off or the tab is in the background. The
  camera page keeps the screen on (Wake Lock API) and has a black screen mode. The Android app
  (phase 2) will remove this limit.
- A browser blocks the sound before the first tap on the page. The monitor shows a "Turn on
  the sound" button. The camera shows a banner if it cannot play the voice of the parent or
  (without MediaStreamTrackProcessor) capture the sound for the relay.
- Direct connections in the same LAN use host candidates. A browser without camera or
  microphone permission hides the local IP address behind an mDNS name. If the network blocks
  mDNS, the media goes through the relay.
- The relay uses TCP. On a bad mobile network, the video can stop for a moment instead of a
  lower quality. The delay is higher than with WebRTC (approximately 0.3 to 0.5 s).
- WebCodecs is necessary for the relay (Chrome 94+, Safari 16.4+, Firefox 130+).
