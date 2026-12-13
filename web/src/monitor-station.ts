/**
 * The monitor side: it connects to each paired camera that is online, shows the video and
 * plays the sound. The parent can talk to the camera (push to talk) and control the torch.
 */
import { cleanName } from "./pairing";
import { CandidateQueue, iceConfig, pathKind, type CameraState, type ControlMessage, type PathKind } from "./rtc";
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
  /** The time when the connection became "disconnected". */
  lostAt: number;
  mic: MediaStreamTrack | null;
}

/** Start a new connection if the old one does not work after this time. */
const CONNECT_TIMEOUT_MS = 15_000;
const DISCONNECT_GRACE_MS = 5_000;

export class MonitorStation {
  private connections = new Map<string, Connection>();
  private stopPairsWatch: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deviceId = "";
  private mic: MediaStream | null = null;
  private stopped = false;

  constructor(private readonly onChange: () => void) {}

  async start() {
    this.deviceId = (await getSettings()).deviceId;
    await this.syncPairs();
    this.stopPairsWatch = onPairsChanged(() => void this.syncPairs());
    this.timer = setInterval(() => this.watchdog(), 2500);
  }

  stop() {
    this.stopped = true;
    for (const c of this.connections.values()) {
      if (c.pc) void c.channel.send("bye", { sid: c.sid });
      this.closePc(c);
      c.channel.stop();
    }
    this.connections.clear();
    this.stopPairsWatch?.();
    if (this.timer) clearInterval(this.timer);
    this.mic?.getTracks().forEach((t) => t.stop());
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
      const view: CameraView = { pair, status: "offline", stream: null, state: {}, path: null, talking: false, log: [] };
      const c: Connection = {
        view, presence: 0, sid: "", pc: null, dc: null, queue: null, helloAt: 0, lostAt: 0, mic: null,
        channel: new SecureChannel(pair, this.deviceId, {
          onMessage: (m) => void this.receive(c, m),
          onPresence: (n) => {
            const before = c.presence;
            c.presence = n;
            if (n > 0 && before === 0 && c.view.status !== "live") void this.hello(c);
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
    c.sid = randomId(9);
    c.helloAt = Date.now();
    c.lostAt = 0;
    c.view.log = [];
    this.trace(c, "hello");
    const s = await getSettings();
    await c.channel.send("hello", { sid: c.sid, name: s.monitorName ?? "" });
    this.updateStatus(c);
  }

  /** Adds a step to the connection log, with the time since the "hello". */
  private trace(c: Connection, text: string) {
    c.view.log.push(`${((Date.now() - c.helloAt) / 1000).toFixed(2)} s  ${text}`);
    if (c.view.log.length > 60) c.view.log.shift();
  }

  private watchdog() {
    const now = Date.now();
    for (const c of this.connections.values()) {
      const state = c.pc?.connectionState;
      if (state === "connected") continue;
      if (c.presence === 0) continue;
      // The peer connection works without the signaling server. Thus only the camera
      // presence, not a connection to the server, starts a new connection.
      if (state === "failed" || (state === "disconnected" && c.lostAt && now - c.lostAt > DISCONNECT_GRACE_MS)) {
        void this.hello(c);
      } else if (now - c.helloAt > CONNECT_TIMEOUT_MS) {
        void this.hello(c);
      }
    }
  }

  private updateStatus(c: Connection) {
    const state = c.pc?.connectionState;
    c.view.status = state === "connected" ? "live" : c.presence > 0 || (c.pc && state !== "failed" && state !== "closed") ? "connecting" : "offline";
    this.onChange();
  }

  private async receive(c: Connection, m: Envelope) {
    switch (m.k) {
      case "offer":
        if (m.sid !== c.sid || typeof m.sdp !== "string") return;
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
          this.updateStatus(c);
        }
        break;
      case "meta":
        if (typeof m.name === "string") await updatePair(c.view.pair.channel, { peerName: cleanName(m.name) });
        break;
      case "unpair":
        this.closePc(c);
        await deletePair(c.view.pair.channel);
        break;
    }
  }

  private async answer(c: Connection, sdp: string) {
    this.closePc(c);
    const pc = new RTCPeerConnection(await iceConfig());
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
      if (pc.connectionState === "connected") {
        c.lostAt = 0;
        void pathKind(pc).then((p) => {
          c.view.path = p;
          this.trace(c, `path ${p}`);
          this.onChange();
        });
      }
      this.updateStatus(c);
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
    c.view.path = null;
    c.view.talking = false;
  }

  private send(channel: string, msg: ControlMessage) {
    const c = this.connections.get(channel);
    if (c?.dc?.readyState === "open") c.dc.send(JSON.stringify(msg));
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
    if (!c?.pc) return;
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

  async unpair(channel: string) {
    const c = this.connections.get(channel);
    await c?.channel.send("unpair");
    if (c) this.closePc(c);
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
