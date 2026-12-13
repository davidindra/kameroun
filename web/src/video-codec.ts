/**
 * Video for the media relay. The camera draws the camera image into a canvas 15 times each
 * second and encodes it with WebCodecs (H.264, else VP8). The monitor decodes the frames
 * into a canvas. Thus no browser media pipeline is necessary, and the server relays only
 * encrypted frames.
 */

const CANDIDATES = ["avc1.42001f", "vp8"];
const FPS = 15;
const MAX_WIDTH = 960;
const BITRATE = 700_000;
/** A key frame each 4 seconds, thus a monitor recovers fast after a lost frame. */
const KEY_INTERVAL_MS = 4000;

function encoderConfig(codec: string, width: number, height: number): VideoEncoderConfig {
  const config: VideoEncoderConfig = { codec, width, height, bitrate: BITRATE, framerate: FPS, latencyMode: "realtime" };
  // Annex B puts the codec parameters into each key frame: the decoder needs no description.
  if (codec.startsWith("avc1")) config.avc = { format: "annexb" };
  return config;
}

export async function videoEncodeCodecs(): Promise<string[]> {
  if (typeof VideoEncoder === "undefined") return [];
  const out: string[] = [];
  for (const codec of CANDIDATES) {
    try {
      if ((await VideoEncoder.isConfigSupported(encoderConfig(codec, 640, 360))).supported) out.push(codec);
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
    this.timer ??= setInterval(() => this.tick(), 1000 / FPS);
  }

  requestKeyFrame() {
    this.keyRequested = true;
  }

  private tick() {
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    const scale = Math.min(1, MAX_WIDTH / v.videoWidth);
    // H.264 needs even dimensions.
    const width = Math.round((v.videoWidth * scale) / 2) * 2;
    const height = Math.round((v.videoHeight * scale) / 2) * 2;
    const size = `${width}x${height}`;
    if (size !== this.size || !this.encoder || this.encoder.state === "closed") this.configure(width, height, size);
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
    this.encoder.configure(encoderConfig(this.codec, width, height));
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
