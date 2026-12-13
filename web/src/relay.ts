/**
 * The media relay sessions. When WebRTC cannot connect, the camera sends encoded and
 * encrypted frames through the server (see media-frames.ts and MediaRelay.cs).
 *
 * Negotiation (sealed signaling messages, see docs/ARCHITECTURE.md):
 *   monitor -> camera: relay       { sid, video[], audio[], talk[] }   what the monitor can use
 *   camera -> monitor: relay-ready { sid, key, video, audio, talk }    the selection and the key
 *   monitor -> camera: relay-stop  { sid }                             WebRTC works now
 */
import { AudioCapture, AudioPlayback, audioDecodeCodecs, audioEncodeCodecs, pickAudioCodec, type AudioCodec } from "./audio-codec";
import { Direction, FrameOpener, FrameSealer, importMediaKey, Kind, newMediaKey, type Frame } from "./media-frames";
import { MediaSocket } from "./media-socket";
import { DEFAULT_HEIGHT, DEFAULT_QUALITY, isMaxHeight, isPreset, LIMITS, RelayRate, relayTarget, type MaxHeight, type QualityPreset } from "./quality";
import type { ControlMessage } from "./rtc";
import { VideoCapture, VideoPlayback, videoDecodeCodecs, videoEncodeCodecs } from "./video-codec";

export interface RelayRequest {
  video: string[];
  audio: AudioCodec[];
  talk: AudioCodec[];
  quality?: QualityPreset;
  height?: MaxHeight;
}

export interface RelayReady {
  key: string;
  video: string;
  audio: AudioCodec;
  talk: AudioCodec;
}

/** The send buffer limit. Above it, the sender drops frames and later sends a key frame. */
const MAX_BUFFERED = 768 * 1024;
const MAX_PENDING = 40;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Sends frames in order through one media socket. */
class Sender {
  private chain = Promise.resolve();
  private pending = 0;
  /** Counters for the technical information. */
  bytes = 0;
  frames = 0;
  dropped = 0;

  constructor(
    private readonly sealer: FrameSealer,
    readonly socket: MediaSocket,
  ) {}

  /** Returns false if the frame was dropped because the connection is too slow. */
  send(frame: Frame): boolean {
    if (!this.socket.open || this.socket.buffered > MAX_BUFFERED || this.pending > MAX_PENDING) {
      this.dropped++;
      return false;
    }
    this.pending++;
    this.chain = this.chain
      .then(() => this.sealer.seal(frame))
      .then((buf) => {
        this.bytes += buf.byteLength;
        this.frames++;
        this.socket.send(buf);
      })
      .catch((e) => console.warn("kameroun: relay send", e))
      .finally(() => this.pending--);
    return true;
  }
}

/** Receives frames in order from one media socket. */
class Receiver {
  private chain = Promise.resolve();
  bytes = 0;
  /** Frames that were not valid (wrong key, replay, different session). */
  refused = 0;

  constructor(
    private readonly opener: FrameOpener,
    private readonly handle: (frame: Frame & { gap: boolean }) => void,
  ) {}

  receive(data: ArrayBuffer) {
    this.bytes += data.byteLength;
    this.chain = this.chain
      .then(() => this.opener.open(data))
      .then((frame) => {
        if (frame) this.handle(frame);
        else this.refused++;
      })
      .catch((e) => console.warn("kameroun: relay receive", e));
  }
}

function controlFrame(msg: ControlMessage): Frame {
  return { kind: Kind.Control, timestamp: 0, data: enc.encode(JSON.stringify(msg)) };
}

function parseControl(data: Uint8Array): ControlMessage | null {
  try {
    return JSON.parse(dec.decode(data)) as ControlMessage;
  } catch {
    return null;
  }
}

interface CameraViewer {
  sid: string;
  sender: Sender;
  receiver: Receiver;
  socket: MediaSocket;
  /** Do not send delta frames before the next key frame. */
  needKey: boolean;
  videoCodec: string;
  audioCodec: AudioCodec;
  talkCodec: AudioCodec;
  talk: AudioPlayback | null;
  started: number;
  quality: QualityPreset;
  maxHeight: MaxHeight;
  rate: RelayRate;
  /** Counters at the last adaptation step. */
  lastDropped: number;
  keyRequests: number;
  lastKeyRequests: number;
}

/** Technical information about the relay of one monitor (camera side). */
export interface CameraRelayStats {
  socketOpen: boolean;
  buffered: number;
  video: string;
  audio: AudioCodec;
  talk: AudioCodec;
  bytesSent: number;
  framesSent: number;
  framesDropped: number;
  bytesReceived: number;
  refused: number;
  encoded: number;
  size: string;
  started: number;
  quality: QualityPreset;
  /** The bit rate that the adaptation allows for this monitor. */
  rate: number;
  /** The target of the shared encoder. */
  encoderBitrate: number;
  encoderFps: number;
}

/** The adaptation runs each second. */
const ADAPT_INTERVAL_MS = 1000;

/** The camera side: one shared encoder for all monitors that use the relay. */
export class CameraRelay {
  private viewers = new Map<string, CameraViewer>();
  private video: VideoCapture | null = null;
  private audio: AudioCapture | null = null;
  private stream: MediaStream | null = null;
  private talkCtx: AudioContext | null = null;
  private adaptTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly hooks: {
      onControl(channel: string, msg: ControlMessage): void;
      onChange(): void;
      onAudioBlocked(): void;
    },
  ) {}

  active(channel: string): boolean {
    const v = this.viewers.get(channel);
    return !!v && v.socket.open;
  }

  has(channel: string): boolean {
    return this.viewers.has(channel);
  }

  stats(channel: string): CameraRelayStats | null {
    const v = this.viewers.get(channel);
    if (!v) return null;
    return {
      socketOpen: v.socket.open,
      buffered: v.socket.buffered,
      video: v.videoCodec,
      audio: v.audioCodec,
      talk: v.talkCodec,
      bytesSent: v.sender.bytes,
      framesSent: v.sender.frames,
      framesDropped: v.sender.dropped,
      bytesReceived: v.receiver.bytes,
      refused: v.receiver.refused,
      encoded: this.video?.encoded ?? 0,
      size: this.video?.size ?? "",
      started: v.started,
      quality: v.quality,
      rate: v.rate.rate,
      encoderBitrate: this.video?.running ? this.video.bitrate : 0,
      encoderFps: this.video?.running ? this.video.fps : 0,
    };
  }

  async add(channel: string, sid: string, request: RelayRequest): Promise<RelayReady | null> {
    this.remove(channel);
    const encVideo = await videoEncodeCodecs();
    const encAudio = await audioEncodeCodecs();
    const decAudio = await audioDecodeCodecs();
    // Keep the codec of the running encoder if the monitor can decode it.
    const videoCodec =
      this.video && request.video.includes(this.video.codec) ? this.video.codec : encVideo.find((c) => request.video.includes(c));
    if (!videoCodec) return null;
    const audioCodec = this.audio && request.audio.includes(this.audio.codec) ? this.audio.codec : pickAudioCodec(encAudio, request.audio);
    const talk = pickAudioCodec(request.talk, decAudio);
    const { key, raw } = await newMediaKey();
    const quality = isPreset(request.quality) ? request.quality : DEFAULT_QUALITY;

    const socket = new MediaSocket(channel, (data) => viewer.receiver.receive(data), () => {
      viewer.needKey = true;
      this.video?.requestKeyFrame();
      this.hooks.onChange();
    });
    const viewer: CameraViewer = {
      sid,
      socket,
      sender: new Sender(new FrameSealer(key, channel, sid, Direction.CameraToMonitor), socket),
      receiver: new Receiver(new FrameOpener(key, channel, sid, Direction.MonitorToCamera), (f) => void this.receive(channel, f)),
      needKey: true,
      videoCodec,
      audioCodec,
      talkCodec: talk,
      talk: null,
      started: Date.now(),
      quality,
      maxHeight: isMaxHeight(request.height) ? request.height : DEFAULT_HEIGHT,
      rate: new RelayRate(quality),
      lastDropped: 0,
      keyRequests: 0,
      lastKeyRequests: 0,
    };
    this.viewers.set(channel, viewer);
    await this.ensureCapture(videoCodec, audioCodec);
    this.updateTarget();
    this.adaptTimer ??= setInterval(() => this.adapt(), ADAPT_INTERVAL_MS);
    return { key: raw, video: videoCodec, audio: audioCodec, talk };
  }

  remove(channel: string) {
    const v = this.viewers.get(channel);
    if (!v) return;
    this.viewers.delete(channel);
    v.socket.close();
    v.talk?.close();
    if (this.viewers.size === 0) {
      this.stopCapture();
      if (this.adaptTimer) clearInterval(this.adaptTimer);
      this.adaptTimer = null;
    } else {
      this.updateTarget();
    }
    this.hooks.onChange();
  }

  /** The monitor selected a different quality. */
  setQuality(channel: string, quality: QualityPreset, maxHeight: MaxHeight) {
    const v = this.viewers.get(channel);
    if (!v || (v.quality === quality && v.maxHeight === maxHeight)) return;
    v.maxHeight = maxHeight;
    v.quality = quality;
    v.rate.setPreset(quality);
    v.needKey = true;
    this.updateTarget();
  }

  /**
   * The bit rate adaptation. A monitor with a slow connection gets a lower bit rate: dropped
   * frames, a full send buffer or key frame requests (lost frames) reduce it.
   */
  private adapt() {
    let changed = false;
    for (const v of this.viewers.values()) {
      if (!LIMITS[v.quality].video || !v.socket.open) continue;
      const bytesPerSecond = v.rate.rate / 8;
      const dropped = v.sender.dropped - v.lastDropped;
      const keys = v.keyRequests - v.lastKeyRequests;
      v.lastDropped = v.sender.dropped;
      v.lastKeyRequests = v.keyRequests;
      const congested = dropped > 0 || keys > 0 || v.socket.buffered > bytesPerSecond / 2;
      const idle = v.socket.buffered < bytesPerSecond / 10;
      if (v.rate.update(congested, idle)) changed = true;
    }
    if (changed) this.updateTarget();
  }

  /**
   * One encoder serves all monitors on the relay. It uses the lowest target of the monitors
   * that want video, thus no monitor gets more data than its connection can carry.
   */
  private updateTarget() {
    if (!this.video) return;
    const targets = [...this.viewers.values()]
      .filter((v) => LIMITS[v.quality].video)
      .map((v) => relayTarget(v.quality, v.rate.rate, v.maxHeight));
    if (!targets.length) {
      this.video.pause();
      return;
    }
    // The lowest bit rate and the lowest resolution of all monitors on the relay.
    const target = { ...targets.reduce((a, b) => (b.bitrate < a.bitrate ? b : a)), height: Math.min(...targets.map((x) => x.height)) };
    this.video.setTarget(target);
    this.video.start();
  }

  stopAll() {
    for (const channel of [...this.viewers.keys()]) this.remove(channel);
    void this.talkCtx?.close().catch(() => {});
    this.talkCtx = null;
  }

  /** The camera has a new stream (switch camera, capture again). */
  setStream(stream: MediaStream | null) {
    this.stream = stream;
    this.video?.setTrack(stream?.getVideoTracks()[0] ?? null);
    if (this.audio) {
      const codec = this.audio.codec;
      this.audio.stop();
      this.audio = null;
      void this.startAudio(codec);
    }
  }

  sendControl(channel: string, msg: ControlMessage) {
    this.viewers.get(channel)?.sender.send(controlFrame(msg));
  }

  /** Lets the sound play and the capture run after a tap (the autoplay rule of browsers). */
  resumeAudio() {
    void this.talkCtx?.resume().catch(() => {});
    this.audio?.resume();
  }

  get audioBlocked(): boolean {
    return this.talkCtx?.state === "suspended" || !!this.audio?.blocked;
  }

  private async ensureCapture(videoCodec: string, audioCodec: AudioCodec) {
    if (this.video?.codec !== videoCodec) {
      this.video?.stop();
      this.video = new VideoCapture(videoCodec, (key, ts, data) => this.emit({ kind: key ? Kind.VideoKey : Kind.VideoDelta, timestamp: ts, data }));
      this.video.setTrack(this.stream?.getVideoTracks()[0] ?? null);
      this.video.start();
    }
    this.video.requestKeyFrame();
    if (this.audio?.codec !== audioCodec) {
      this.audio?.stop();
      this.audio = null;
      await this.startAudio(audioCodec);
    }
  }

  private async startAudio(codec: AudioCodec) {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    const capture = new AudioCapture(track, codec, (ts, data) => this.emit({ kind: Kind.Audio, timestamp: ts, data }));
    this.audio = capture;
    await capture.start();
    if (capture.blocked) this.hooks.onAudioBlocked();
  }

  private stopCapture() {
    this.video?.stop();
    this.video = null;
    this.audio?.stop();
    this.audio = null;
  }

  private emit(frame: Frame) {
    const isVideo = frame.kind === Kind.VideoKey || frame.kind === Kind.VideoDelta;
    for (const v of this.viewers.values()) {
      if (isVideo) {
        if (!LIMITS[v.quality].video) continue;
        if (v.needKey && frame.kind !== Kind.VideoKey) continue;
        if (v.sender.send(frame)) v.needKey = false;
        else {
          // The frame was dropped: the next delta frames are of no use without it.
          v.needKey = true;
          this.video?.requestKeyFrame();
        }
      } else {
        v.sender.send(frame);
      }
    }
  }

  private async receive(channel: string, frame: Frame) {
    const v = this.viewers.get(channel);
    if (!v) return;
    if (frame.kind === Kind.Control) {
      const msg = parseControl(frame.data);
      if (!msg) return;
      if (msg.type === "key") {
        v.keyRequests++;
        v.needKey = true;
        this.video?.requestKeyFrame();
      } else {
        this.hooks.onControl(channel, msg);
      }
    } else if (frame.kind === Kind.Audio) {
      if (!v.talk) {
        this.talkCtx ??= new AudioContext({ sampleRate: 48_000 });
        v.talk = await AudioPlayback.create(this.talkCtx, v.talkCodec);
        v.talk.output.connect(this.talkCtx.destination);
        if (this.talkCtx.state === "suspended") {
          void this.talkCtx.resume().catch(() => {});
          if (this.talkCtx.state === "suspended") this.hooks.onAudioBlocked();
        }
      }
      v.talk.push(frame.timestamp, frame.data);
    }
  }
}

/** What the monitor can decode and encode, for the "relay" request. */
export async function relayRequest(quality: QualityPreset, height: MaxHeight): Promise<RelayRequest> {
  return { video: await videoDecodeCodecs(), audio: await audioDecodeCodecs(), talk: await audioEncodeCodecs(), quality, height };
}

/** The monitor side of one relay session. */
export class MonitorRelay {
  readonly video: VideoPlayback;
  private constructor(
    readonly audio: AudioPlayback,
    private readonly sender: Sender,
    private readonly socket: MediaSocket,
    video: VideoPlayback,
    private readonly ready: RelayReady,
  ) {
    this.video = video;
  }

  private capture: AudioCapture | null = null;
  private talking = false;
  private lastAudio = 0;
  private receiver: Receiver | null = null;
  private readonly started = Date.now();
  /** Counters for the technical information. */
  counts = { videoFrames: 0, keyFrames: 0, audioPackets: 0, gaps: 0 };

  static async create(
    channel: string,
    sid: string,
    ready: RelayReady,
    ctx: AudioContext,
    onControl: (msg: ControlMessage) => void,
  ): Promise<MonitorRelay> {
    const key = await importMediaKey(ready.key);
    const audio = await AudioPlayback.create(ctx, ready.audio);
    let relay: MonitorRelay | null = null;
    const receiver = new Receiver(new FrameOpener(key, channel, sid, Direction.CameraToMonitor), (f) => {
      if (!relay) return;
      if (f.gap) {
        relay.counts.gaps++;
        relay.video.lost();
      }
      if (f.kind === Kind.VideoKey || f.kind === Kind.VideoDelta) {
        relay.counts.videoFrames++;
        if (f.kind === Kind.VideoKey) relay.counts.keyFrames++;
        relay.video.push(f.kind === Kind.VideoKey, f.timestamp, f.data);
      } else if (f.kind === Kind.Audio) {
        relay.counts.audioPackets++;
        relay.lastAudio = Date.now();
        relay.audio.push(f.timestamp, f.data);
      } else if (f.kind === Kind.Control) {
        const msg = parseControl(f.data);
        if (msg) onControl(msg);
      }
    });
    // When the socket opens, ask for a key frame and the camera state: the camera sent the
    // state before this socket was open, and the server does not keep frames.
    const socket = new MediaSocket(channel, (data) => receiver.receive(data), () => {
      relay?.sendControl({ type: "key" });
      relay?.sendControl({ type: "get-state" });
    });
    const sender = new Sender(new FrameSealer(key, channel, sid, Direction.MonitorToCamera), socket);
    const video = new VideoPlayback(ready.video, () => relay?.sendControl({ type: "key" }));
    relay = new MonitorRelay(audio, sender, socket, video, ready);
    relay.receiver = receiver;
    return relay;
  }

  /** The time of the last video frame or sound that arrived. */
  get lastMedia(): number {
    return Math.max(this.video.lastFrame, this.lastAudio);
  }

  sendControl(msg: ControlMessage) {
    this.sender.send(controlFrame(msg));
  }

  /** Technical information about this relay session (monitor side). */
  stats() {
    return {
      ...this.counts,
      socketOpen: this.socket.open,
      video: this.ready.video,
      audio: this.ready.audio,
      talk: this.ready.talk,
      bytesReceived: this.receiver?.bytes ?? 0,
      refused: this.receiver?.refused ?? 0,
      bytesSent: this.sender.bytes,
      decoded: this.video.decoded,
      keyRequests: this.video.keyRequests,
      width: this.video.canvas.width,
      height: this.video.canvas.height,
      lastMedia: this.lastMedia,
      started: this.started,
    };
  }

  /** Sends the voice of the parent while "on" is true. */
  async talk(on: boolean, mic: MediaStreamTrack) {
    this.talking = on;
    if (on && !this.capture) {
      this.capture = new AudioCapture(mic, this.ready.talk, (ts, data) => {
        if (this.talking) this.sender.send({ kind: Kind.Audio, timestamp: ts, data });
      });
      await this.capture.start();
    }
    this.sendControl({ type: "talk", on });
  }

  close() {
    this.capture?.stop();
    this.socket.close();
    this.video.close();
    this.audio.close();
  }
}
