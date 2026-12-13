/**
 * Video for the media relay. The camera draws the camera image into a canvas and encodes it
 * with WebCodecs (H.264, else VP8). The target (bit rate, frame rate, maximum height) comes
 * from the quality preset and the bit rate adaptation (see quality.ts). The monitor decodes the frames
 * into a canvas. Thus no browser media pipeline is necessary, and the server relays only
 * encrypted frames.
 */

import type { VideoTarget } from "./quality";

/** H.264 baseline level 4.0 (1080p), else VP8. */
const CANDIDATES = ["avc1.420028", "vp8"];
const DEFAULT_TARGET: VideoTarget = { bitrate: 900_000, fps: 20, height: 1080 };
/** A key frame each 4 seconds, thus a monitor recovers fast after a lost frame. */
const KEY_INTERVAL_MS = 4000;

function encoderConfig(codec: string, width: number, height: number, target = DEFAULT_TARGET): VideoEncoderConfig {
  const config: VideoEncoderConfig = {
    codec,
    width,
    height,
    bitrate: target.bitrate,
    framerate: Math.max(1, target.fps),
    latencyMode: "realtime",
  };
  // Annex B puts the codec parameters into each key frame: the decoder needs no description.
  if (codec.startsWith("avc1")) config.avc = { format: "annexb" };
  return config;
}

export async function videoEncodeCodecs(): Promise<string[]> {
  if (typeof VideoEncoder === "undefined") return [];
  const out: string[] = [];
  for (const codec of CANDIDATES) {
    try {
      if ((await VideoEncoder.isConfigSupported(encoderConfig(codec, 1920, 1080))).supported) out.push(codec);
    } catch {
      // Not supported.
    }
  }
  return out;
}

export async function videoDecodeCodecs(): Promise<string[]> {
  if (typeof VideoDecoder === "undefined") return [];
  const out: string[] = [];
  for (const codec of CANDIDATES) {
    try {
      if ((await VideoDecoder.isConfigSupported({ codec, optimizeForLatency: true })).supported) out.push(codec);
    } catch {
      // Not supported.
    }
  }
  return out;
}

export type VideoChunkHandler = (key: boolean, timestamp: number, data: Uint8Array<ArrayBuffer>) => void;

/** The camera side: encodes a video track. */
export class VideoCapture {
  private readonly video: HTMLVideoElement;
  private readonly canvas = document.createElement("canvas");
  private readonly ctx2d = this.canvas.getContext("2d", { alpha: false })!;
  private encoder: VideoEncoder | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The encoded size, for example "960x540". */
  size = "";
  /** The number of encoded frames. */
  encoded = 0;
  private keyRequested = true;
  private lastKey = 0;
  private target = DEFAULT_TARGET;
  private configured = "";

  constructor(
    readonly codec: string,
    private readonly onChunk: VideoChunkHandler,
  ) {
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    // Some browsers do not update a video element that is not in the document.
    this.video.style.cssText = "position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0";
    document.body.append(this.video);
  }

  setTrack(track: MediaStreamTrack | null) {
    this.video.srcObject = track ? new MediaStream([track]) : null;
    if (track) void this.video.play().catch(() => {});
    this.keyRequested = true;
  }

  start() {
    if (this.timer || this.target.fps <= 0) return;
    this.timer = setInterval(() => this.tick(), 1000 / this.target.fps);
  }

  /** Stops the encoding but keeps the capture (for example when all monitors want sound only). */
  pause() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  get bitrate(): number {
    return this.target.bitrate;
  }

  get fps(): number {
    return this.target.fps;
  }

  /** Sets a new target. The encoder changes at the next frame. */
  setTarget(target: VideoTarget) {
    const fpsChanged = target.fps !== this.target.fps;
    this.target = target;
    if (fpsChanged && this.timer) {
      this.pause();
      this.start();
    }
  }

  requestKeyFrame() {
    this.keyRequested = true;
  }

  private tick() {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    // The target height applies to the short side, thus a portrait image also keeps 1080p.
    const scale = Math.min(1, this.target.height / Math.min(v.videoWidth, v.videoHeight));
    // H.264 needs even dimensions.
    const width = Math.round((v.videoWidth * scale) / 2) * 2;
    const height = Math.round((v.videoHeight * scale) / 2) * 2;
    const size = `${width}x${height}`;
    const config = `${size}/${this.target.bitrate}/${this.target.fps}`;
    if (!this.encoder || this.encoder.state === "closed" || size !== this.size) this.configure(width, height, size);
    else if (config !== this.configured) {
      // A new bit rate or frame rate: configure the same encoder again.
      this.encoder.configure(encoderConfig(this.codec, width, height, this.target));
      this.configured = config;
      this.keyRequested = true;
    }
    const encoder = this.encoder!;
    // Skip a frame if the encoder is slow: a delay is worse than a lower frame rate.
    if (encoder.encodeQueueSize > 2) return;
    this.ctx2d.drawImage(v, 0, 0, width, height);
    const now = performance.now();
    const key = this.keyRequested || now - this.lastKey > KEY_INTERVAL_MS;
    if (key) {
      this.keyRequested = false;
      this.lastKey = now;
    }
    const frame = new VideoFrame(this.canvas, { timestamp: Math.round(now * 1000) });
    encoder.encode(frame, { keyFrame: key });
    frame.close();
  }

  private configure(width: number, height: number, size: string) {
    if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
    this.canvas.width = width;
    this.canvas.height = height;
    this.size = size;
    this.encoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        this.encoded++;
        this.onChunk(chunk.type === "key", chunk.timestamp, data);
      },
      error: (e) => {
        console.warn("kameroun: video encoder", e);
        this.size = "";
      },
    });
    this.encoder.configure(encoderConfig(this.codec, width, height, this.target));
    this.configured = `${size}/${this.target.bitrate}/${this.target.fps}`;
    this.keyRequested = true;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
    this.encoder = null;
    this.video.srcObject = null;
    this.video.remove();
  }
}

/** The monitor side: decodes the frames into a canvas. */
export class VideoPlayback {
  readonly canvas = document.createElement("canvas");
  private readonly ctx2d = this.canvas.getContext("2d", { alpha: false })!;
  private decoder: VideoDecoder | null = null;
  private waitForKey = true;
  /** The time of the last frame that was shown. */
  lastFrame = 0;
  decoded = 0;
  keyRequests = 0;

  constructor(
    private readonly codec: string,
    private readonly onNeedKeyFrame: () => void,
  ) {
    this.canvas.className = "relay-canvas";
    this.reset();
  }

  private reset() {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = new VideoDecoder({
      output: (frame) => {
        if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
          this.canvas.width = frame.displayWidth;
          this.canvas.height = frame.displayHeight;
        }
        this.ctx2d.drawImage(frame, 0, 0);
        frame.close();
        this.decoded++;
        this.lastFrame = Date.now();
      },
      error: (e) => {
        console.warn("kameroun: video decoder", e);
        this.lost();
      },
    });
    this.decoder.configure({ codec: this.codec, optimizeForLatency: true });
    this.waitForKey = true;
  }

  /** Call this when frames are missing: the decoder needs a new key frame. */
  lost() {
    if (this.decoder?.state === "closed") this.reset();
    this.waitForKey = true;
    this.keyRequests++;
    this.onNeedKeyFrame();
  }

  push(key: boolean, timestamp: number, data: Uint8Array<ArrayBuffer>) {
    if (!this.decoder || this.decoder.state !== "configured") return;
    if (this.waitForKey && !key) return;
    this.waitForKey = false;
    // Drop frames if the decoder is slow, and wait for the next key frame.
    if (this.decoder.decodeQueueSize > 10) {
      this.lost();
      return;
    }
    this.decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }));
  }

  close() {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = null;
  }
}
