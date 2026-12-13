/**
 * The monitor side: it connects to each paired camera that is online, shows the video and
 * plays the sound. The parent can talk to the camera (push to talk) and control the torch.
 */
import { cleanName } from "./pairing";
import { t } from "./i18n";
import { MonitorRelay, relayRequest, type RelayReady } from "./relay";
import { age, batteryText, bytes, duration, qualityName, signalingState, webrtcSections, yesNo, type Rates, type Section } from "./tech";
import { DEFAULT_HEIGHT, DEFAULT_QUALITY, type MaxHeight, type QualityPreset } from "./quality";
import { CandidateQueue, forceServer, rtcConfig, type CameraState, type ControlMessage, type PathKind } from "./rtc";
import { SecureChannel, type Envelope } from "./secure-channel";
import { deletePair, getSettings, listPairs, onPairsChanged, updatePair, type Pair } from "./store";
import { randomId } from "./util";

export type CameraStatus = "offline" | "connecting" | "live";

export interface CameraView {
  pair: Pair;
  status: CameraStatus;
  stream: MediaStream | null;
  state: CameraState;
  path: PathKind | null;
  talking: boolean;
  /** The steps of the last connection, to find the cause of a slow connection. */
  log: string[];
  /** The canvas of the media relay, if the media goes through the server. */
  relayCanvas: HTMLCanvasElement | null;
  /** The sound of the media relay. The page connects it to the speakers and the meter. */
  relayAudio: AudioNode | null;
}

interface Connection {
  view: CameraView;
  channel: SecureChannel;
  presence: number;
  sid: string;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  queue: CandidateQueue | null;
  /** The time of the last "hello". */
  helloAt: number;
  /** The time of the offer of the session, 0 before it arrives. */
  offerAt: number;
  /** The time when the connection became "disconnected". */
  lostAt: number;
  mic: MediaStreamTrack | null;
  relay: MonitorRelay | null;
  /** The time of the "relay" request, 0 if there is none. */
  relayAt: number;
}

/**
 * Use the media relay if WebRTC does not connect in this time after the offer. In the same
 * network, ICE connects in less than 1 s. The time starts at the offer, not at the hello: the
 * camera can need some seconds to start the capture (power saving, the first start).
 */
const RELAY_AFTER_MS = 3_000;
/** Use the media relay if no offer arrives in this time after the hello. */
const OFFER_TIMEOUT_MS = 8_000;
/** Start a new session if nothing works after this time. */
const CONNECT_TIMEOUT_MS = 20_000;
const DISCONNECT_GRACE_MS = 4_000;
/** The relay is "live" while media arrived in this time. */
const RELAY_STALL_MS = 6_000;

export class MonitorStation {
  private connections = new Map<string, Connection>();
  private stopPairsWatch: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deviceId = "";
  private mic: MediaStream | null = null;
  private stopped = false;
  /** One audio context for the relay sound and the sound meters. A tap starts it. */
  readonly audioCtx = new AudioContext({ sampleRate: 48_000 });

  constructor(private readonly onChange: () => void) {}

  async start() {
    this.deviceId = (await getSettings()).deviceId;
    await this.syncPairs();
    this.stopPairsWatch = onPairsChanged(() => void this.syncPairs());
    this.timer = setInterval(() => this.watchdog(), 1000);
  }

  stop() {
    this.stopped = true;
    for (const c of this.connections.values()) {
      // Also for the relay: the camera then stops the relay and can go to power saving.
      if (c.sid) void c.channel.send("bye", { sid: c.sid });
      this.closePc(c);
      c.channel.stop();
    }
    this.connections.clear();
    this.stopPairsWatch?.();
    if (this.timer) clearInterval(this.timer);
    this.mic?.getTracks().forEach((t) => t.stop());
    void this.audioCtx.close().catch(() => {});
  }

  cameras(): CameraView[] {
    return [...this.connections.values()].map((c) => c.view).sort((a, b) => a.pair.created - b.pair.created);
  }

  private async syncPairs() {
    if (this.stopped) return;
    const pairs = await listPairs("monitor");
    const wanted = new Map(pairs.map((p) => [p.channel, p]));
    for (const [channel, c] of this.connections) {
      if (!wanted.has(channel)) {
        this.closePc(c);
        c.channel.stop();
        this.connections.delete(channel);
      } else {
        c.view.pair = wanted.get(channel)!;
      }
    }
    for (const pair of pairs) {
      if (this.connections.has(pair.channel)) continue;
      const view: CameraView = {
        pair, status: "offline", stream: null, state: {}, path: null, talking: false, log: [], relayCanvas: null, relayAudio: null,
      };
      const c: Connection = {
        view, presence: 0, sid: "", pc: null, dc: null, queue: null, helloAt: 0, offerAt: 0, lostAt: 0, mic: null, relay: null, relayAt: 0,
        channel: new SecureChannel(pair, this.deviceId, {
          onMessage: (m) => void this.receive(c, m),
          onPresence: (n) => {
            const before = c.presence;
            c.presence = n;
            if (n > 0 && before === 0 && !this.live(c)) void this.hello(c);
            this.updateStatus(c);
          },
        }),
      };
      this.connections.set(pair.channel, c);
      c.channel.start();
    }
    this.onChange();
  }

  /** Asks the camera for a new connection. The camera answers with an offer. */
  private async hello(c: Connection) {
    this.closePc(c);
    this.closeRelay(c);
    c.sid = randomId(9);
    c.helloAt = Date.now();
    c.offerAt = 0;
    c.lostAt = 0;
    // Keep the log of the sessions before: the cause of a slow start can be there.
    if (c.view.log.length) c.view.log.push(`--- ${t("new session")} ${new Date().toLocaleTimeString()} ---`);
    if (forceServer) {
      await this.requestRelay(c);
    } else {
      this.trace(c, "hello");
      const s = await getSettings();
      await c.channel.send("hello", { sid: c.sid, name: s.monitorName ?? "", quality: this.quality(c), height: this.maxHeight(c) });
    }
    this.updateStatus(c);
  }

  private quality(c: Connection): QualityPreset {
    return c.view.pair.quality ?? DEFAULT_QUALITY;
  }

  private maxHeight(c: Connection): MaxHeight {
    return c.view.pair.maxHeight ?? DEFAULT_HEIGHT;
  }

  /** Saves the quality and the maximum resolution for a camera and tells the camera. */
  async setQuality(channel: string, change: { preset?: QualityPreset; height?: MaxHeight }) {
    const c = this.connections.get(channel);
    if (!c) return;
    const preset = change.preset ?? this.quality(c);
    const height = change.height ?? this.maxHeight(c);
    c.view.pair = { ...c.view.pair, quality: preset, maxHeight: height };
    await updatePair(channel, { quality: preset, maxHeight: height });
    this.send(channel, { type: "quality", preset, height });
    this.onChange();
  }

  /** Saves the rotation of the video of a camera (only on this monitor). */
  async setRotation(channel: string, rotation: number) {
    const c = this.connections.get(channel);
    if (!c) return;
    c.view.pair = { ...c.view.pair, rotation };
    await updatePair(channel, { rotation });
    this.onChange();
  }

  /** Asks the camera to send the media through the server. */
  private async requestRelay(c: Connection, reason = "") {
    c.relayAt = Date.now();
    this.trace(c, `relay request${reason ? ` (${reason})` : ""}`);
    await c.channel.send("relay", { sid: c.sid, ...(await relayRequest(this.quality(c), this.maxHeight(c))) });
  }

  private async startRelay(c: Connection, ready: RelayReady) {
    this.closeRelay(c);
    const sid = c.sid;
    const relay = await MonitorRelay.create(c.view.pair.channel, sid, ready, this.audioCtx, (msg) => {
      if (msg.type === "state") {
        c.view.state = msg.state;
        this.onChange();
      }
    });
    if (c.sid !== sid) return relay.close();
    c.relay = relay;
    c.view.relayCanvas = relay.video.canvas;
    c.view.relayAudio = relay.audio.output;
    this.trace(c, `relay ready (${ready.video}, ${ready.audio})`);
    this.updateStatus(c);
  }

  private closeRelay(c: Connection) {
    c.relay?.close();
    c.relay = null;
    c.relayAt = 0;
    c.view.relayCanvas = null;
    c.view.relayAudio = null;
  }

  private directLive(c: Connection): boolean {
    return c.pc?.connectionState === "connected";
  }

  private relayLive(c: Connection): boolean {
    return !!c.relay && Date.now() - c.relay.lastMedia < RELAY_STALL_MS;
  }

  private live(c: Connection): boolean {
    return this.directLive(c) || this.relayLive(c);
  }

  /** Adds a step to the connection log, with the time since the "hello". */
  private trace(c: Connection, text: string) {
    c.view.log.push(`${((Date.now() - c.helloAt) / 1000).toFixed(2)} s  ${text}`);
    while (c.view.log.length > 200) c.view.log.shift();
  }

  private watchdog() {
    const now = Date.now();
    for (const c of this.connections.values()) {
      const state = c.pc?.connectionState;
      if (this.directLive(c)) {
        // WebRTC works: the relay is not necessary any more.
        if (c.relay || c.relayAt) {
          this.trace(c, "direct connection, relay stop");
          void c.channel.send("relay-stop", { sid: c.sid });
          this.closeRelay(c);
          this.updateStatus(c);
        }
        continue;
      }
      if (this.relayLive(c)) {
        if (c.view.status !== "live") this.updateStatus(c);
        continue;
      }
      if (c.presence === 0 && !c.relay) continue;
      const lost = state === "disconnected" && c.lostAt && now - c.lostAt > DISCONNECT_GRACE_MS;
      if (c.relay && now - c.relayAt > RELAY_STALL_MS && c.relay.lastMedia > 0) {
        this.trace(c, "relay stalled");
        void this.hello(c);
      } else if (
        !c.relayAt &&
        (state === "failed" || lost || (c.offerAt ? now - c.offerAt > RELAY_AFTER_MS : now - c.helloAt > OFFER_TIMEOUT_MS))
      ) {
        // WebRTC does not work (yet): use the relay. WebRTC can still connect later.
        const reason = state === "failed" ? "WebRTC failed" : lost ? "WebRTC lost" : c.offerAt ? "no WebRTC connection" : "no offer";
        void this.requestRelay(c, reason);
      } else if (now - c.helloAt > CONNECT_TIMEOUT_MS) {
        this.trace(c, "timeout");
        void this.hello(c);
      } else if (c.view.status === "live") {
        this.updateStatus(c);
      }
    }
  }

  private updateStatus(c: Connection) {
    const state = c.pc?.connectionState;
    const direct = this.directLive(c);
    const relay = !direct && this.relayLive(c);
    c.view.status =
      direct || relay ? "live" : c.presence > 0 || c.relay || (c.pc && state !== "failed" && state !== "closed") ? "connecting" : "offline";
    c.view.path = direct ? "direct" : relay ? "server" : null;
    this.onChange();
  }

  private async receive(c: Connection, m: Envelope) {
    switch (m.k) {
      case "offer":
        if (m.sid !== c.sid || typeof m.sdp !== "string") return;
        c.offerAt = Date.now();
        this.trace(c, "offer");
        if (typeof m.name === "string") await updatePair(c.view.pair.channel, { peerName: cleanName(m.name) });
        await this.answer(c, m.sdp);
        break;
      case "ice":
        if (m.sid === c.sid && c.queue && m.c && typeof m.c === "object") {
          this.trace(c, `remote candidate ${candidateKind((m.c as RTCIceCandidateInit).candidate)}`);
          await c.queue.add(m.c as RTCIceCandidateInit);
        }
        break;
      case "bye":
        if (m.sid === c.sid) {
          this.closePc(c);
          this.closeRelay(c);
          this.updateStatus(c);
        }
        break;
      case "relay-ready":
        if (m.sid === c.sid && typeof m.key === "string" && typeof m.video === "string") await this.startRelay(c, m as unknown as RelayReady);
        break;
      case "relay-fail":
        if (m.sid === c.sid) this.trace(c, `relay failed: ${String(m.reason)}`);
        break;
      case "meta":
        if (typeof m.name === "string") await updatePair(c.view.pair.channel, { peerName: cleanName(m.name) });
        break;
      case "unpair":
        this.closePc(c);
        this.closeRelay(c);
        await deletePair(c.view.pair.channel);
        break;
    }
  }

  private async answer(c: Connection, sdp: string) {
    this.closePc(c);
    const pc = new RTCPeerConnection(rtcConfig);
    const sid = c.sid;
    c.pc = pc;
    c.queue = new CandidateQueue(pc);
    c.dc = pc.createDataChannel("control", { negotiated: true, id: 0 });
    c.dc.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data)) as ControlMessage;
        if (msg.type === "state") {
          c.view.state = msg.state;
          this.onChange();
        }
      } catch {
        // Ignore a message that is not valid.
      }
    };
    const stream = new MediaStream();
    c.view.stream = stream;
    pc.ontrack = (e) => {
      stream.addTrack(e.track);
      this.onChange();
    };
    pc.onicecandidate = (e) => {
      if (c.pc !== pc) return;
      this.trace(c, e.candidate ? `local candidate ${candidateKind(e.candidate.candidate)}` : "local candidates complete");
      if (e.candidate) void c.channel.send("ice", { sid, c: e.candidate.toJSON() });
    };
    pc.oniceconnectionstatechange = () => c.pc === pc && this.trace(c, `ice ${pc.iceConnectionState}`);
    pc.onconnectionstatechange = () => {
      if (c.pc !== pc) return;
      if (pc.connectionState === "disconnected") c.lostAt = Date.now();
      this.trace(c, `connection ${pc.connectionState}`);
      if (pc.connectionState === "connected") c.lostAt = 0;
      this.updateStatus(c);
      // Stop the relay at once when WebRTC connects.
      if (pc.connectionState === "connected") this.watchdog();
    };

    await pc.setRemoteDescription({ type: "offer", sdp });
    for (const t of pc.getTransceivers()) {
      if (t.receiver.track.kind === "audio") {
        // Send the voice of the parent on the audio transceiver, see talk().
        t.direction = "sendrecv";
        c.mic = this.mic ? this.mic.getAudioTracks()[0].clone() : null;
        if (c.mic) {
          c.mic.enabled = false;
          await t.sender.replaceTrack(c.mic);
        }
      }
    }
    await pc.setLocalDescription(await pc.createAnswer());
    await c.queue.flush();
    await c.channel.send("answer", { sid, sdp: pc.localDescription!.sdp });
    this.trace(c, "answer");
    this.updateStatus(c);
  }

  private closePc(c: Connection) {
    c.dc?.close();
    c.pc?.close();
    c.mic?.stop();
    c.pc = null;
    c.dc = null;
    c.queue = null;
    c.mic = null;
    c.view.stream = null;
    c.view.talking = false;
  }

  private send(channel: string, msg: ControlMessage) {
    const c = this.connections.get(channel);
    if (c?.dc?.readyState === "open") c.dc.send(JSON.stringify(msg));
    else c?.relay?.sendControl(msg);
  }

  setTorch(channel: string, on: boolean) {
    this.send(channel, { type: "torch", on });
  }

  switchCamera(channel: string) {
    this.send(channel, { type: "switch" });
  }

  /** Starts or stops the voice of the parent to one camera. */
  async talk(channel: string, on: boolean) {
    const c = this.connections.get(channel);
    if (!c) return;
    if (c.relay && !this.directLive(c)) {
      this.mic ??= await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      await c.relay.talk(on, this.mic.getAudioTracks()[0]);
      c.view.talking = on;
      this.onChange();
      return;
    }
    if (!c.pc) return;
    if (on && !c.mic) {
      this.mic ??= await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const sender = c.pc.getTransceivers().find((t) => t.receiver.track.kind === "audio")?.sender;
      if (!sender) return;
      c.mic = this.mic.getAudioTracks()[0].clone();
      await sender.replaceTrack(c.mic);
    }
    if (c.mic) c.mic.enabled = on;
    c.view.talking = on;
    this.send(channel, { type: "talk", on });
    this.onChange();
  }

  /** Connects again at once, for example after a tap on "Try again". */
  retry(channel: string) {
    const c = this.connections.get(channel);
    if (c) void this.hello(c);
  }

  /** Technical information about the connection to one camera. */
  async techInfo(channel: string, rates: Rates): Promise<Section[]> {
    const c = this.connections.get(channel);
    if (!c) return [];
    const v = c.view;
    const sections: Section[] = [
      {
        title: t("Connection"),
        rows: [
          [t("Path"), v.path === "direct" ? t("direct (WebRTC)") : v.path === "server" ? t("through the server (media relay)") : "—"],
          [t("Status"), v.status === "live" ? t("live") : v.status === "connecting" ? t("connecting") : t("offline")],
          [t("Signaling server"), signalingState()],
          [t("Camera at the server"), yesNo(c.presence > 0)],
          [t("Battery of the camera"), batteryText(v.state.battery)],
          [t("Video quality"), `${qualityName(this.quality(c))}, ${t("maximum {0}p", this.maxHeight(c))}`],
          [t("Session"), c.sid || "—"],
          [t("Session length"), duration(c.helloAt)],
          [t("Paired"), new Date(v.pair.created).toLocaleString()],
        ],
      },
    ];
    if (c.pc) sections.push(...(await webrtcSections(c.pc, rates)));
    if (c.relay) {
      const r = c.relay.stats();
      sections.push({
        title: t("Media relay"),
        rows: [
          [t("WebSocket"), r.socketOpen ? t("connected") : t("disconnected")],
          [t("Codecs"), `${r.video}, ${r.audio}; ${t("talk")}: ${r.talk}`],
          [t("Resolution"), r.width ? `${r.width}x${r.height}` : "—"],
          [t("Bit rate"), rates.rate("relay-in", r.bytesReceived)],
          [t("Received / sent"), `${bytes(r.bytesReceived)} / ${bytes(r.bytesSent)}`],
          [t("Video frames"), t("{0} received, {1} key frames, {2} shown", r.videoFrames, r.keyFrames, r.decoded)],
          [t("Sound packets"), String(r.audioPackets)],
          [t("Lost frames (gaps)"), String(r.gaps)],
          [t("Key frame requests"), String(r.keyRequests)],
          [t("Refused frames"), String(r.refused)],
          [t("Last media"), age(r.lastMedia)],
          [t("Relay length"), duration(r.started)],
        ],
      });
    } else if (c.relayAt) {
      sections.push({ title: t("Media relay"), rows: [[t("Status"), t("requested {0}", age(c.relayAt))]] });
    }
    return sections;
  }

  connectionLog(channel: string): string[] {
    return this.connections.get(channel)?.view.log ?? [];
  }

  async unpair(channel: string) {
    const c = this.connections.get(channel);
    await c?.channel.send("unpair");
    if (c) {
      this.closePc(c);
      this.closeRelay(c);
    }
    await deletePair(channel);
  }
}

/** Describes an ICE candidate for the log, for example "host udp (mdns)" or "relay tcp". */
function candidateKind(candidate: string | undefined): string {
  if (!candidate) return "end";
  const parts = candidate.split(" ");
  const type = parts[parts.indexOf("typ") + 1] ?? "?";
  const protocol = parts[2]?.toLowerCase() ?? "?";
  const mdns = parts[4]?.endsWith(".local") ? " (mdns)" : "";
  return `${type} ${protocol}${mdns}`;
}
