/**
 * The camera side: it captures the video and the sound and sends them to each paired
 * monitor that asks for them. It keeps one RTCPeerConnection for each monitor.
 */
import { t } from "./i18n";
import { CameraRelay, type RelayRequest } from "./relay";
import { batteryText, bytes, duration, kbps, qualityName, signalingState, webrtcSections, yesNo, type Rates, type Section } from "./tech";
import { DEFAULT_HEIGHT, DEFAULT_QUALITY, isMaxHeight, isPreset, type MaxHeight, type QualityPreset } from "./quality";
import { applyQuality, CandidateQueue, rtcConfig, type CameraState, type ControlMessage, type PathKind } from "./rtc";
import { SecureChannel, type Envelope } from "./secure-channel";
import { cleanName } from "./pairing";
import { deletePair, getSettings, listPairs, onPairsChanged, updatePair, updateSettings, type Pair } from "./store";

/** One session with one monitor: WebRTC, the media relay, or both for a short time. */
interface Session {
  sid: string;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  queue: CandidateQueue | null;
  audio: HTMLAudioElement;
  talking: boolean;
  started: number;
  quality: QualityPreset;
  maxHeight: MaxHeight;
}

export interface ViewerInfo {
  pair: Pair;
  online: boolean;
  connected: boolean;
  path: PathKind | null;
  talking: boolean;
}

// Capture 1080p if the camera can do it (decision of David): a lower quality reduces the
// frame rate and the bit rate, not the resolution.
const VIDEO = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } };
// No noise suppression: it can remove quiet sounds of the baby. Echo cancellation is
// necessary because the camera also plays the voice of the parent.
const AUDIO = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };

/** The part of the Battery Status API that Kameroun uses (only Chromium browsers have it). */
interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };

/** Stop the capture when no monitor watched for this time: the camera and the encoder use much battery. */
// The debug parameter "?standby=<seconds>" sets a shorter time for the end-to-end test.
const STANDBY_AFTER_MS = (Number(new URLSearchParams(location.search).get("standby")) || 30) * 1000;
/** "Show the preview" keeps the capture on for this time. */
const PREVIEW_MS = 60_000;

export class CameraStation {
  stream: MediaStream | null = null;
  /** The capture is off because no monitor watches. A "hello" starts it again. */
  standby = false;
  private idleSince = 0;
  private previewUntil = 0;
  private paused = false;
  private wantTorch = false;
  private capturing: Promise<void> | null = null;
  private standbyTimer: ReturnType<typeof setInterval> | null = null;
  state: CameraState = {};
  private channels = new Map<string, SecureChannel>();
  private presence = new Map<string, number>();
  private sessions = new Map<string, Session>();
  private pairs: Pair[] = [];
  private stopPairsWatch: (() => void) | null = null;
  private deviceId = "";
  private stopped = false;
  private readonly relay: CameraRelay;

  constructor(private readonly onChange: () => void) {
    this.relay = new CameraRelay({
      onControl: (channel, msg) => {
        const s = this.sessions.get(channel);
        if (s) this.control(s, msg);
      },
      onChange: () => this.onChange(),
      onAudioBlocked: () => {
        this.state.audioBlocked = true;
        this.broadcastState();
      },
    });
  }

  async start() {
    const settings = await getSettings();
    this.deviceId = settings.deviceId;
    await this.capture();
    await this.syncPairs();
    this.stopPairsWatch = onPairsChanged(() => void this.syncPairs());
    this.standbyTimer = setInterval(() => this.checkStandby(), 2000);
    await this.watchBattery();
  }

  private stopBatteryWatch: (() => void) | null = null;

  /** Sends the battery level to the monitors, thus the parent sees when to charge the phone. */
  private async watchBattery() {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    if (!nav.getBattery) return;
    let battery: BatteryManagerLike;
    try {
      battery = await nav.getBattery();
    } catch {
      return;
    }
    const update = () => {
      // Round to whole percent: small changes do not need a message.
      const level = Math.round(battery.level * 100) / 100;
      const prev = this.state.battery;
      if (prev?.level === level && prev.charging === battery.charging) return;
      this.state.battery = { level, charging: battery.charging };
      this.broadcastState();
    };
    battery.addEventListener("levelchange", update);
    battery.addEventListener("chargingchange", update);
    this.stopBatteryWatch = () => {
      battery.removeEventListener("levelchange", update);
      battery.removeEventListener("chargingchange", update);
    };
    if (this.stopped) this.stopBatteryWatch();
    else update();
  }

  stop() {
    this.stopped = true;
    this.stopBatteryWatch?.();
    if (this.standbyTimer) clearInterval(this.standbyTimer);
    for (const [channel, s] of this.sessions) {
      void this.channels.get(channel)?.send("bye", { sid: s.sid });
      this.closeSession(channel);
    }
    this.channels.forEach((c) => c.stop());
    this.channels.clear();
    this.stopPairsWatch?.();
    this.relay.stopAll();
    this.releaseCapture();
  }

  viewers(): ViewerInfo[] {
    return this.pairs.map((pair) => {
      const s = this.sessions.get(pair.channel);
      const direct = s?.pc?.connectionState === "connected";
      const server = this.relay.active(pair.channel);
      return {
        pair,
        online: (this.presence.get(pair.channel) ?? 0) > 0,
        connected: direct || server,
        path: direct ? "direct" : server ? "server" : null,
        talking: s?.talking ?? false,
      };
    });
  }

  // ---- capture ----

  private async capture(videoInput?: string) {
    const settings = await getSettings();
    const id = videoInput ?? settings.videoInput;
    const video = id ? { ...VIDEO, deviceId: { exact: id } } : { ...VIDEO, facingMode: { ideal: "environment" } };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: AUDIO });
    } catch (e) {
      // The saved camera may be gone. Try again with any camera.
      if (!id) throw e;
      stream = await navigator.mediaDevices.getUserMedia({ video: VIDEO, audio: AUDIO });
    }
    this.setStream(stream);
    const devices = await navigator.mediaDevices.enumerateDevices();
    this.state.canSwitch = devices.filter((d) => d.kind === "videoinput").length > 1;
    this.updateTorchCapability();
  }

  private setStream(stream: MediaStream) {
    this.stream = stream;
    const video = stream.getVideoTracks()[0] ?? null;
    const audio = stream.getAudioTracks()[0] ?? null;
    // Give the new tracks to the existing connections, without a new negotiation.
    for (const s of this.sessions.values()) {
      for (const t of s.pc?.getTransceivers() ?? []) {
        const kind = t.receiver.track.kind;
        void t.sender.replaceTrack(kind === "video" ? video : audio).catch(() => {});
      }
      // A different camera can have a different size: calculate the scale again.
      if (s.pc) void applyQuality(s.pc, s.quality, s.maxHeight);
    }
    this.relay.setStream(stream);
    this.onChange();
  }

  private releaseCapture() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  /** Stops the camera for a moment, for example to scan a QR code with it. */
  async pauseCapture() {
    this.paused = true;
    this.releaseCapture();
    this.onChange();
  }

  async resumeCapture() {
    this.paused = false;
    this.idleSince = 0;
    await this.ensureCapture();
  }

  /** Starts the capture if it is off (standby). Many callers can wait for the same start. */
  private async ensureCapture() {
    if (this.stream || this.stopped || this.paused) return;
    this.capturing ??= (async () => {
      try {
        await this.capture();
        this.standby = false;
        if (this.wantTorch) await this.setTorch(true);
        this.onChange();
      } finally {
        this.capturing = null;
      }
    })();
    await this.capturing;
  }

  /** Shows the preview for a time, also when no monitor watches. */
  async showPreview() {
    this.previewUntil = Date.now() + PREVIEW_MS;
    await this.ensureCapture();
  }

  private checkStandby() {
    if (this.stopped || this.paused || !this.stream || this.capturing) return;
    const watched = [...this.sessions].some(
      ([channel, s]) =>
        // A relay without the monitor at the signaling server sends to nobody.
        (this.relay.has(channel) && (this.presence.get(channel) ?? 0) > 0) || (s.pc !== null && s.pc.connectionState !== "closed" && s.pc.connectionState !== "failed"),
    );
    // Without pairs, the user still prepares the camera and needs the preview.
    if (watched || this.pairs.length === 0 || Date.now() < this.previewUntil) {
      this.idleSince = 0;
      return;
    }
    this.idleSince ||= Date.now();
    if (Date.now() - this.idleSince < STANDBY_AFTER_MS) return;
    this.idleSince = 0;
    this.wantTorch = !!this.state.torch;
    this.state.torch = false;
    this.releaseCapture();
    this.standby = true;
    this.onChange();
  }

  async switchCamera() {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    if (devices.length < 2) return;
    const current = this.stream?.getVideoTracks()[0]?.getSettings().deviceId;
    const index = devices.findIndex((d) => d.deviceId === current);
    const next = devices[(index + 1) % devices.length].deviceId;
    // Some phones cannot open two cameras at the same time: stop the old camera first.
    this.releaseCapture();
    this.state.torch = false;
    await this.capture(next);
    await updateSettings({ videoInput: next });
    this.broadcastState();
  }

  private updateTorchCapability() {
    const track = this.stream?.getVideoTracks()[0];
    const caps = (track?.getCapabilities?.() ?? {}) as TorchCapabilities;
    this.state.torchAvailable = caps.torch === true;
    if (!this.state.torchAvailable) this.state.torch = false;
  }

  async setTorch(on: boolean) {
    const track = this.stream?.getVideoTracks()[0];
    if (!track || !this.state.torchAvailable) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.state.torch = on;
      this.wantTorch = on;
    } catch (e) {
      console.warn("kameroun: torch failed", e);
    }
    this.broadcastState();
  }

  // ---- sound of the parent ----

  /** Plays the sound again after a tap, if the browser blocked the autoplay. */
  unblockAudio() {
    for (const s of this.sessions.values()) void s.audio.play().catch(() => {});
    this.relay.resumeAudio();
    this.state.audioBlocked = false;
    this.broadcastState();
  }

  // ---- pairs and signaling ----

  private async syncPairs() {
    if (this.stopped) return;
    this.pairs = await listPairs("camera");
    const wanted = new Set(this.pairs.map((p) => p.channel));
    for (const [channel, ch] of this.channels) {
      if (!wanted.has(channel)) {
        ch.stop();
        this.channels.delete(channel);
        this.closeSession(channel);
      }
    }
    for (const pair of this.pairs) {
      if (this.channels.has(pair.channel)) continue;
      const ch = new SecureChannel(pair, this.deviceId, {
        onMessage: (m) => void this.receive(pair.channel, m),
        onPresence: (n) => {
          this.presence.set(pair.channel, n);
          this.onChange();
        },
      });
      this.channels.set(pair.channel, ch);
      ch.start();
    }
    this.onChange();
  }

  /** Saves the name of the camera and tells it to the paired monitors. */
  async rename(name: string) {
    const cameraName = cleanName(name);
    await updateSettings({ cameraName });
    for (const ch of this.channels.values()) void ch.send("meta", { name: cameraName });
  }

  /** Technical information about the connection to one monitor, and about the capture. */
  async techInfo(channel: string, rates: Rates): Promise<Section[]> {
    const s = this.sessions.get(channel);
    const viewer = this.viewers().find((v) => v.pair.channel === channel);
    const sections: Section[] = [
      {
        title: t("Connection"),
        rows: [
          [t("Path"), viewer?.path === "direct" ? t("direct (WebRTC)") : viewer?.path === "server" ? t("through the server (media relay)") : "—"],
          [t("Signaling server"), signalingState()],
          [t("Monitor at the server"), yesNo(!!viewer?.online)],
          [t("Video quality"), s ? `${qualityName(s.quality)}, ${t("maximum {0}p", s.maxHeight)}` : "—"],
          [t("Session"), s?.sid ?? "—"],
          [t("Session length"), duration(s?.started ?? 0)],
          [t("Paired"), viewer ? new Date(viewer.pair.created).toLocaleString() : "—"],
        ],
      },
    ];
    const video = this.stream?.getVideoTracks()[0];
    const audio = this.stream?.getAudioTracks()[0];
    const vs = video?.getSettings();
    const as = audio?.getSettings();
    sections.push({
      title: t("Capture"),
      rows: [
        [t("Camera"), video ? `${video.label || "?"}${vs?.facingMode ? ` (${vs.facingMode})` : ""}` : "—"],
        [t("Resolution"), vs?.width ? `${vs.width}x${vs.height}` : "—"],
        [t("Frame rate"), vs?.frameRate ? `${Math.round(vs.frameRate)} fps` : "—"],
        [t("Battery"), batteryText(this.state.battery)],
        [t("Torch"), this.state.torchAvailable ? yesNo(!!this.state.torch) : t("not available")],
        [t("Microphone"), audio?.label || "—"],
        [t("Sample rate"), as?.sampleRate ? `${as.sampleRate} Hz` : "—"],
        [
          t("Echo cancellation / noise suppression / gain control"),
          as ? `${yesNo(!!as.echoCancellation)} / ${yesNo(!!as.noiseSuppression)} / ${yesNo(!!as.autoGainControl)}` : "—",
        ],
      ],
    });
    if (s?.pc) sections.push(...(await webrtcSections(s.pc, rates)));
    const r = this.relay.stats(channel);
    if (r) {
      sections.push({
        title: t("Media relay"),
        rows: [
          [t("WebSocket"), r.socketOpen ? t("connected") : t("disconnected")],
          [t("Codecs"), `${r.video}, ${r.audio}; ${t("talk")}: ${r.talk}`],
          [t("Resolution"), r.size || "—"],
          [t("Bit rate"), rates.rate("relay-out", r.bytesSent)],
          [t("Allowed bit rate"), kbps(r.rate)],
          [t("Encoder"), r.encoderBitrate ? `${kbps(r.encoderBitrate)}, ${r.encoderFps} fps` : t("paused")],
          [t("Received / sent"), `${bytes(r.bytesReceived)} / ${bytes(r.bytesSent)}`],
          [t("Sent frames"), String(r.framesSent)],
          [t("Dropped frames"), String(r.framesDropped)],
          [t("Send buffer"), bytes(r.buffered)],
          [t("Refused frames"), String(r.refused)],
          [t("Relay length"), duration(r.started)],
        ],
      });
    }
    return sections;
  }

  async unpair(channel: string) {
    await this.channels.get(channel)?.send("unpair");
    this.closeSession(channel);
    await deletePair(channel);
  }

  private async receive(channel: string, m: Envelope) {
    const sid = typeof m.sid === "string" ? m.sid : "";
    const s = this.sessions.get(channel);
    switch (m.k) {
      case "hello":
        if (typeof m.name === "string") await updatePair(channel, { peerName: cleanName(m.name) });
        await this.startSession(channel, sid, isPreset(m.quality) ? m.quality : DEFAULT_QUALITY, isMaxHeight(m.height) ? m.height : DEFAULT_HEIGHT);
        break;
      case "answer":
        if (s?.pc && s.sid === sid && typeof m.sdp === "string" && s.pc.signalingState === "have-local-offer") {
          await s.pc.setRemoteDescription({ type: "answer", sdp: m.sdp });
          await s.queue?.flush();
          await applyQuality(s.pc, s.quality, s.maxHeight);
        }
        break;
      case "ice":
        if (s?.sid === sid && m.c && typeof m.c === "object") await s.queue?.add(m.c as RTCIceCandidateInit);
        break;
      case "relay":
        await this.startRelay(channel, sid, m as unknown as RelayRequest);
        break;
      case "relay-stop":
        if (s?.sid === sid) this.relay.remove(channel);
        break;
      case "bye":
        if (s?.sid === sid) this.closeSession(channel);
        break;
      case "unpair":
        this.closeSession(channel);
        await deletePair(channel);
        break;
    }
  }

  private async startSession(channel: string, sid: string, quality: QualityPreset, maxHeight: MaxHeight) {
    const ch = this.channels.get(channel);
    if (!ch || !sid || this.stopped) return;
    await this.ensureCapture().catch((e) => console.warn("kameroun: capture failed", e));
    this.closeSession(channel);
    const pc = new RTCPeerConnection(rtcConfig);
    const stream = this.stream ?? new MediaStream();
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0];
    pc.addTransceiver(video ?? "video", { direction: "sendonly", streams: [stream] });
    // "sendrecv": the monitor can send the voice of the parent on the same transceiver.
    pc.addTransceiver(audio ?? "audio", { direction: "sendrecv", streams: [stream] });
    const dc = pc.createDataChannel("control", { negotiated: true, id: 0 });
    const s: Session = { sid, pc, dc, queue: new CandidateQueue(pc), audio: new Audio(), talking: false, started: Date.now(), quality, maxHeight };
    s.audio.autoplay = true;
    this.sessions.set(channel, s);

    dc.onopen = () => this.sendState(s);
    dc.onmessage = (e) => {
      try {
        this.control(s, JSON.parse(String(e.data)) as ControlMessage);
      } catch {
        // Ignore a message that is not valid.
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) void ch.send("ice", { sid, c: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      if (e.track.kind !== "audio") return;
      s.audio.srcObject = new MediaStream([e.track]);
      s.audio.play().catch(() => {
        this.state.audioBlocked = true;
        this.broadcastState();
      });
    };
    pc.onconnectionstatechange = () => {
      // A failed WebRTC connection does not end the session: the monitor can use the relay.
      if (pc.connectionState === "failed" && this.sessions.get(channel) === s && !this.relay.has(channel)) {
        s.pc?.close();
      }
      this.onChange();
    };

    await pc.setLocalDescription(await pc.createOffer());
    const name = (await getSettings()).cameraName ?? "";
    await ch.send("offer", { sid, sdp: pc.localDescription!.sdp, name });
    this.onChange();
  }

  /** Starts the media relay for a monitor that cannot connect with WebRTC. */
  private async startRelay(channel: string, sid: string, request: RelayRequest) {
    const ch = this.channels.get(channel);
    if (!ch || !sid || this.stopped) return;
    const quality = isPreset(request.quality) ? request.quality : DEFAULT_QUALITY;
    await this.ensureCapture().catch((e) => console.warn("kameroun: capture failed", e));
    let s = this.sessions.get(channel);
    if (s?.sid !== sid) {
      this.closeSession(channel);
      s = { sid, pc: null, dc: null, queue: null, audio: new Audio(), talking: false, started: Date.now(), quality, maxHeight: DEFAULT_HEIGHT };
      this.sessions.set(channel, s);
    }
    s.quality = quality;
    s.maxHeight = isMaxHeight(request.height) ? request.height : DEFAULT_HEIGHT;
    const valid = Array.isArray(request.video) && Array.isArray(request.audio) && Array.isArray(request.talk);
    const ready = valid ? await this.relay.add(channel, sid, request) : null;
    if (!ready) {
      await ch.send("relay-fail", { sid, reason: "codec" });
      return;
    }
    await ch.send("relay-ready", { sid, ...ready });
    this.sendState(s);
    this.onChange();
  }

  private closeSession(channel: string) {
    const s = this.sessions.get(channel);
    if (!s) return;
    this.sessions.delete(channel);
    s.dc?.close();
    s.pc?.close();
    s.audio.srcObject = null;
    this.relay.remove(channel);
    this.onChange();
  }

  private control(s: Session, msg: ControlMessage) {
    if (msg.type === "torch") void this.setTorch(!!msg.on);
    else if (msg.type === "switch") void this.switchCamera();
    else if (msg.type === "get-state") this.sendState(s);
    else if (msg.type === "quality" && isPreset(msg.preset)) {
      s.quality = msg.preset;
      if (isMaxHeight(msg.height)) s.maxHeight = msg.height;
      if (s.pc) void applyQuality(s.pc, s.quality, s.maxHeight);
      for (const [channel, x] of this.sessions) if (x === s) this.relay.setQuality(channel, s.quality, s.maxHeight);
      this.onChange();
    }
    else if (msg.type === "talk") {
      s.talking = !!msg.on;
      if (s.talking) void s.audio.play().catch(() => {});
      this.state.talking = [...this.sessions.values()].some((x) => x.talking);
      this.onChange();
    }
  }

  private sendState(s: Session) {
    const { torch, torchAvailable, canSwitch, audioBlocked, battery } = this.state;
    const msg: ControlMessage = { type: "state", state: { torch, torchAvailable, canSwitch, audioBlocked, battery } };
    if (s.dc?.readyState === "open") s.dc.send(JSON.stringify(msg));
    for (const [channel, x] of this.sessions) if (x === s) this.relay.sendControl(channel, msg);
  }

  private broadcastState() {
    this.sessions.forEach((s) => this.sendState(s));
    this.onChange();
  }
}
