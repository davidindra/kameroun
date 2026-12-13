# Kameroun: instructions for Claude

Kameroun is a baby monitor that runs in the browser. One device is the camera, the other
device is the monitor. The user pairs the devices with a QR code, and WebRTC sends the video
and the sound end to end encrypted. If WebRTC cannot connect directly, the media goes
encrypted through the media relay of the server (only HTTPS, no TURN server). See `README.md` for the features, `docs/ARCHITECTURE.md`
for the protocol and the security, and `docs/PLAN.md` for the status and the next work.

## Language rules (mandatory)

1. **Write all content of the repository in English.** This applies to code, identifiers,
   comments, log messages, error messages, tests, documentation (`*.md`), this file,
   configuration examples and commit messages.
2. **Write code comments and documentation in ASD-STE100 Simplified Technical English**
   (see the rules below).
3. **Czech text is permitted only in `web/src/locales/cs.json`.** It contains the Czech
   translations of the user interface. Write the English text in the code and add the Czech
   translation to `cs.json` (see "User interface text" below).
4. **Talk to the user (David) in Czech.** The language rules apply to the repository only,
   not to the conversation.

Exception: the svc file of the devenv (`../../services/kameroun.toml`) is outside of this
repository and follows the rules of the devenv (Czech comments).

### Enforcement

The rules are checked automatically. Do not bypass the checks (for example with
`git commit --no-verify`). If a check fails, correct the text.

- `tools/check-english` finds Czech letters in tracked files. Run it before each commit.
- Git hooks in `.githooks/` run the check on staged files (`pre-commit`) and on the commit
  message (`commit-msg`). After a new clone, enable them: `git config core.hooksPath .githooks`.
- A Claude Code hook (`.claude/settings.json`) runs the check after each Write or Edit and
  returns an error if Czech text is found.
- The test `web/src/i18n.test.ts` makes sure that each English text has a Czech translation,
  that `cs.json` has no unused keys, and that the placeholders agree.

The check finds only letters with Czech diacritics. Czech words without diacritics are not
found, but rule 1 applies to them too.

### ASD-STE100 rules for comments and documentation

- Use simple and common words. Use one word for one meaning and keep the terms consistent
  (see "Terms" below).
- Write short sentences: procedures 20 words maximum, descriptions 25 words maximum.
- Write one instruction in one sentence. Use the imperative for instructions
  ("Close the connection.", not "The connection should be closed.").
- Use the active voice. Use the present tense, past tense and future tense only.
- Do not use "-ing" words as nouns or adjectives (write "the pairing room" only as a
  technical name; write "the message that arrives", not "the incoming message").
- Use articles ("the", "a") and do not omit them.
- Do not use phrasal verbs when a simple verb is available ("start", not "set up";
  "examine", not "look into").
- Write a maximum of six sentences in a paragraph.
- In code comments, tell why the code does something, not only what it does.

### Terms

| term | meaning |
|---|---|
| camera | the device next to the baby; it sends the video and the sound |
| monitor | the device of the parent; it shows the video and plays the sound |
| pair | two devices that know a shared key; stored on both devices |
| host, guest | in a pairing: the device that shows the QR code, and the device that scans it |
| channel | a random identifier on the signaling server; one channel for each pair |
| pairing room | the channel of one QR code; it is used only for the pairing |
| session | one RTCPeerConnection between a camera and a monitor |
| safety code | four emoji that both devices of a pair show |
| media relay | the `/media` WebSocket relay of the server; the path "server" in the user interface |
| session key | the AES-GCM key of the media relay for one session |

## User interface text

- `t("English text", arg0, …)` from `web/src/i18n.ts` translates a text. `{0}`, `{1}` are
  the arguments.
- `plural(n, "{0} monitor", "{0} monitors")` translates a count. The key in `cs.json` is
  the English "other" form. Czech has three forms: 1, 2 to 4, 0 and 5 or more.
- Add the Czech translation of each new English text to `web/src/locales/cs.json`.
  The test finds only literal strings in `t(…)` and `plural(…)`: do not give a variable to
  these functions.
- The language comes from `localStorage` (`kameroun-lang`), else from the browser language
  (Czech for `cs` and `sk`), else English.

## Work

- Server: `dotnet build` and `dotnet test` in the repository root.
- Web client: `npm run build`, `npm test` and `npm run check` in `web/`. The build output goes
  to `src/Kameroun/wwwroot/` (not in git).
- Development instance: svc `kameroun` in the devenv (`svc up kameroun`):
  `kameroun:web` on https://david-homelab:32055, and https://kameroun.davidindra.cz through
  a reverse proxy of David. After a change: `svc restart kameroun:web` (it builds the web
  client and the server).
- End-to-end test with two headless browsers and fake media:
  `node e2e/e2e.mjs` in `web/` (`E2E_LANG=cs`, `E2E_SHOTS=<folder>`, `E2E_NO_DIRECT=1` blocks
  WebRTC on the monitor). Run it, also with `E2E_NO_DIRECT=1`, after each change of the
  protocol, the camera, the monitor, the relay or the pairing. `?server=1` on the monitor
  page forces the media relay. The headless Chrome has no emoji
  font: the safety code shows as boxes in screenshots.
- Test the user interface on real phones when you change the media or the layout. Fake media
  in headless Chrome does not show problems of real cameras, autoplay or the wake lock.
- Commit when a change is complete and the tests pass. **Push only when the user tells you
  to.** The repository has no remote yet.
- Commit messages: English, imperative subject line, ASD-STE100 body.
- Update `docs/PLAN.md` when a task starts or is complete.

## Security rules

- The server must not get a key, a QR secret or a message in clear text. All data between
  the devices goes through `SecureChannel` (sealed), WebRTC (DTLS) or the media relay
  (frames encrypted with the session key, `media-frames.ts`).
- The QR secret is only in the URL fragment. Remove it from the address bar at once.
- Keep the pair keys as non-extractable `CryptoKey` objects.
- Do not log channel identifiers, SDP or ICE candidates on the server.
- Do not add a third-party service (STUN, analytics, fonts, CDN). All requests go to the
  origin of the site.
- Do not add a TURN server or other ports: the site must work with only HTTPS.
