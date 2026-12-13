# Kameroun: architecture and security

## Parts

```
  camera (browser)                                            monitor (browser)
  ┌──────────────┐        WebRTC media, DTLS-SRTP (E2E)        ┌──────────────┐
  │ getUserMedia │◄───────────── direct, or through ──────────►│ video, sound │
  │ CameraStation│               the TURN relay                │MonitorStation│
  └──────┬───────┘                                             └──────┬───────┘
         │ sealed messages (AES-GCM, pair key)                        │
         └──────────────► Kameroun server (ASP.NET Core) ◄────────────┘
                          ├─ /ws        signaling relay, memory only
                          ├─ /api/ice   STUN/TURN servers, temporary TURN credentials
                          └─ /          the web client (static files)
                          coturn (TURN/STUN), same image
```

- **Web client** (`web/`): TypeScript without a framework, built with Vite. It is a
  single-page application with four pages: `/` (start page), `/camera`, `/monitor` and
  `/pair` (the page that a scanned QR code opens).
- **Server** (`src/Kameroun/`): ASP.NET Core on .NET 10. It has no database. It relays
  opaque messages between the members of a channel and gives TURN credentials.
- **TURN server**: coturn. The Docker image starts it next to the server
  (`docker/entrypoint.sh`). The server and coturn share a secret (`use-auth-secret`).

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
8 members for each channel, 32 connections for each IP address. A client that breaks a limit
or sends a message that is not valid loses the connection.

Each pair has one channel. The data `d` is `base64url(iv ‖ AES-GCM(pair key, json))`. The
additional data of AES-GCM is the channel identifier. The JSON (the "envelope") contains
`k` (kind), `f` (sender device), `m` (random message identifier) and the fields of the kind.

| kind | from | fields | meaning |
|---|---|---|---|
| `hello` | monitor | `sid`, `name` | start a new session |
| `offer` | camera | `sid`, `sdp`, `name` | the SDP offer of the camera |
| `answer` | monitor | `sid`, `sdp` | the SDP answer |
| `ice` | both | `sid`, `c` | one ICE candidate |
| `bye` | both | `sid` | the session ends |
| `meta` | camera | `name` | the camera has a new name |
| `unpair` | both | | the other device removed the pair |

## Sessions

- The monitor starts each session. It sends `hello` with a new `sid` when the camera comes
  online (presence 0 → 1), when the connection failed, when it stayed "disconnected" for 5 s,
  or when no connection came in 15 s.
- The camera closes the old session of the monitor and sends an offer. It sends the video
  (`sendonly`) and the sound (`sendrecv`, the monitor can send the voice of the parent on it).
- The monitor sets its audio transceiver to `sendrecv`. "Push to talk" puts a clone of the
  microphone track on it with `replaceTrack()` and switches `enabled` on and off. Thus there is
  no new negotiation.
- A negotiated data channel `control` (id 0) carries the state of the camera (torch, more
  cameras, talk) and the commands of the monitor (torch, switch camera, talk).
- A session that works continues without the signaling server. Presence 0 only shows that the
  camera is offline when there is no working session.
- The camera can have sessions with more monitors. A monitor can show more cameras.

## Security

- **Media**: WebRTC encrypts the media with DTLS-SRTP. The DTLS fingerprints are in the SDP,
  and the SDP is in sealed messages. Thus nobody without the pair key can put itself between
  the devices, also not the server or the TURN relay.
- **Signaling**: AES-256-GCM with a random 96-bit IV. The server sees only the channel
  identifiers, the size and the time of the messages, and the IP addresses of the clients.
- **Replay**: the server can send an old message again. The devices ignore a known message
  identifier, and they ignore SDP and ICE for a different `sid`. An old `hello` can close a
  session; the monitor then starts a new one. The server can always stop the service, thus
  this is not a new risk.
- **Keys at rest**: the pair keys are non-extractable `CryptoKey` objects in IndexedDB. A script
  on the same origin can use them, but it cannot read them.
- **Web page**: a strict Content Security Policy (`default-src 'self'`, no inline scripts),
  `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`. The `/ws` endpoint refuses other
  origins.
- **TURN**: the credentials are temporary (48 h, HMAC of coturn `use-auth-secret`). Each
  visitor of the site can get them, thus coturn refuses relays to private networks (unless
  `KAMEROUN_TURN_ALLOW_PRIVATE_PEERS=true`), refuses TCP relays and limits the allocations.
  `/api/ice` has a rate limit of 60 requests each minute for each IP address.
- **What the operator of the server can know**: the IP addresses of the devices, when they
  are online, and how many devices use the same channel. The operator cannot see or hear
  the content.

## Known limits

- A browser stops the camera when the screen is off or the tab is in the background. The
  camera page keeps the screen on (Wake Lock API) and has a black screen mode. The Android app
  (phase 2) will remove this limit.
- A browser blocks the sound before the first tap on the page. The monitor shows a "Turn on
  the sound" button. The camera shows a banner if it cannot play the voice of the parent.
- Direct connections in the same LAN use host candidates. Some browsers hide the local IP
  address behind an mDNS name; this works in most home networks.
