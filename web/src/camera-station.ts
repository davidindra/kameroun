/**
 * The camera side: it captures the video and the sound and sends them to each paired
 * monitor that asks for them. It keeps one RTCPeerConnection for each monitor.
 */
import { CandidateQueue, iceConfig, pathKind, type CameraState, type ControlMessage, type PathKind } from "./rtc";
import { SecureChannel, type Envelope } from "./secure-channel";
import { cleanName } from "./pairing";
import { deletePair, getSettings, listPairs, onPairsChanged, updatePair, updateSettings, type Pair } from "./store";

interface Session {
  sid: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  queue: CandidateQueue;
  audio: HTMLAudioElement;
  talking: boolean;
  path: PathKind | null;
}

export interface ViewerInfo {
  pair: Pair;
  online: boolean;
  connected: boolean;
  path: PathKind | null;
  talking: boolean;
}

const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } };
// No noise suppression: it can remove quiet sounds of the baby. Echo cancellation is
// necessary because the camera also plays the voice of the parent.
const AUDIO = { echoCancellation: true, noiseSuppression: false, autoGainControl: true };

type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };

export class CameraStation {
  stream: MediaStream | null = null;
  state: CameraState = {};
  private channels = new Map<string, SecureChannel>();
  private presence = new Map<string, number>();
  private sessions = new Map<string, Session>();
  private pairs: Pair[] = [];
  private stopPairsWatch: (() => void) | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private deviceId = "";
  private stopped = false;

  constructor(private readonly onChange: () => void) {}

  async start() {
    const settings = await getSettings();
    this.deviceId = settings.deviceId;
    await this.capture();
    await this.syncPairs();
    this.stopPairsWatch = onPairsChanged(() => void this.syncPairs());
    this.statsTimer = setInterval(() => void this.updatePaths(), 5000);
  }

  stop() {
    this.stopped = true;
    for (const [channel, s] of this.sessions) {
      void this.channels.get(channel)?.send("bye", { sid: s.sid });
      this.closeSession(channel);
    }
    this.channels.forEach((c) => c.stop());
    this.channels.clear();
    this.stopPairsWatch?.();
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.releaseCapture();
  }

  viewers(): ViewerInfo[] {
    return this.pairs.map((pair) => {
      const s = this.sessions.get(pair.channel);
      return {
        pair,
        online: (this.presence.get(pair.channel) ?? 0) > 0,
        connected: s?.pc.connectionState === "connected",
        path: s?.path ?? null,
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
      for (const t of s.pc.getTransceivers()) {
        const kind = t.receiver.track.kind;
        void t.sender.replaceTrack(kind === "video" ? video : audio).catch(() => {});
      }
    }
    this.onChange();
  }

  private releaseCapture() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  /** Stops the camera for a moment, for example to scan a QR code with it. */
  async pauseCapture() {
    this.releaseCapture();
    this.onChange();
  }

  async resumeCapture() {
    if (!this.stream && !this.stopped) await this.capture();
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
    } catch (e) {
      console.warn("kameroun: torch failed", e);
    }
    this.broadcastState();
  }

  // ---- sound of the parent ----

  /** Plays the sound again after a tap, if the browser blocked the autoplay. */
  unblockAudio() {
    for (const s of this.sessions.values()) void s.audio.play().catch(() => {});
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
        await this.startSession(channel, sid);
        break;
      case "answer":
        if (s?.sid === sid && typeof m.sdp === "string" && s.pc.signalingState === "have-local-offer") {
          await s.pc.setRemoteDescription({ type: "answer", sdp: m.sdp });
          await s.queue.flush();
        }
        break;
      case "ice":
        if (s?.sid === sid && m.c && typeof m.c === "object") await s.queue.add(m.c as RTCIceCandidateInit);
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

  private async startSession(channel: string, sid: string) {
    const ch = this.channels.get(channel);
    if (!ch || !sid || this.stopped) return;
    this.closeSession(channel);
    const pc = new RTCPeerConnection(await iceConfig());
    const stream = this.stream ?? new MediaStream();
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0];
    pc.addTransceiver(video ?? "video", { direction: "sendonly", streams: [stream] });
    // "sendrecv": the monitor can send the voice of the parent on the same transceiver.
    pc.addTransceiver(audio ?? "audio", { direction: "sendrecv", streams: [stream] });
    const dc = pc.createDataChannel("control", { negotiated: true, id: 0 });
    const s: Session = { sid, pc, dc, queue: new CandidateQueue(pc), audio: new Audio(), talking: false, path: null };
    s.audio.autoplay = true;
    this.sessions.set(channel, s);

    dc.onopen = () => this.sendState(s);
    dc.onmessage = (e) => this.control(s, e.data);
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
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        // The monitor starts a new connection. Do not keep the old one.
        if (this.sessions.get(channel) === s) this.closeSession(channel);
      }
      if (pc.connectionState === "connected") void this.updatePaths();
      this.onChange();
    };

    await pc.setLocalDescription(await pc.createOffer());
    const name = (await getSettings()).cameraName ?? "";
    await ch.send("offer", { sid, sdp: pc.localDescription!.sdp, name });
    this.onChange();
  }

  private closeSession(channel: string) {
    const s = this.sessions.get(channel);
    if (!s) return;
    this.sessions.delete(channel);
    s.dc.close();
    s.pc.close();
    s.audio.srcObject = null;
    this.onChange();
  }

  private control(s: Session, data: unknown) {
    let msg: ControlMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === "torch") void this.setTorch(!!msg.on);
    else if (msg.type === "switch") void this.switchCamera();
    else if (msg.type === "talk") {
      s.talking = !!msg.on;
      if (s.talking) void s.audio.play().catch(() => {});
      this.state.talking = [...this.sessions.values()].some((x) => x.talking);
      this.onChange();
    }
  }

  private sendState(s: Session) {
    if (s.dc.readyState !== "open") return;
    const { torch, torchAvailable, canSwitch, audioBlocked } = this.state;
    const msg: ControlMessage = { type: "state", state: { torch, torchAvailable, canSwitch, audioBlocked } };
    s.dc.send(JSON.stringify(msg));
  }

  private broadcastState() {
    this.sessions.forEach((s) => this.sendState(s));
    this.onChange();
  }

  private async updatePaths() {
    let changed = false;
    for (const s of this.sessions.values()) {
      if (s.pc.connectionState !== "connected") continue;
      const path = await pathKind(s.pc).catch(() => null);
      if (path !== s.path) {
        s.path = path;
        changed = true;
      }
    }
    if (changed) this.onChange();
  }
}
