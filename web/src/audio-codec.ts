/**
 * Audio for the media relay: capture and encode on the sender, decode and play on the
 * receiver. All audio is mono at 48 kHz. The codec is Opus (WebCodecs). A browser without
 * the Opus encoder or decoder uses "pcm16": 16-bit samples at 16 kHz (256 kbit/s).
 */

export type AudioCodec = "opus" | "pcm16";

const RATE = 48_000;
const OPUS: AudioEncoderConfig = { codec: "opus", sampleRate: RATE, numberOfChannels: 1, bitrate: 32_000 };

export async function audioEncodeCodecs(): Promise<AudioCodec[]> {
  try {
    if (typeof AudioEncoder !== "undefined" && (await AudioEncoder.isConfigSupported(OPUS)).supported) return ["opus", "pcm16"];
  } catch {
    // Not supported.
  }
  return ["pcm16"];
}

export async function audioDecodeCodecs(): Promise<AudioCodec[]> {
  try {
    if (typeof AudioDecoder !== "undefined" && (await AudioDecoder.isConfigSupported({ codec: "opus", sampleRate: RATE, numberOfChannels: 1 })).supported)
      return ["opus", "pcm16"];
  } catch {
    // Not supported.
  }
  return ["pcm16"];
}

/** Selects the first codec of the sender that the receiver can decode. */
export function pickAudioCodec(sender: AudioCodec[], receiver: AudioCodec[]): AudioCodec {
  return sender.find((c) => receiver.includes(c)) ?? "pcm16";
}

const worklets = new WeakMap<BaseAudioContext, Promise<void>>();

/** Loads the worklets (public/audio-worklets.js) into an audio context, one time. */
export function loadWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = worklets.get(ctx);
  if (!p) {
    p = ctx.audioWorklet.addModule("/audio-worklets.js");
    worklets.set(ctx, p);
  }
  return p;
}

type TrackProcessorCtor = new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<AudioData> };

/**
 * Captures a microphone track and gives encoded packets. Chrome gives the samples directly
 * (MediaStreamTrackProcessor), thus no audio context and no tap on the page is necessary.
 * Other browsers use an AudioWorklet.
 */
export class AudioCapture {
  private encoder: AudioEncoder | null = null;
  private stopped = false;
  private samples = 0;
  private ctx: AudioContext | null = null;
  private reader: ReadableStreamDefaultReader<AudioData> | null = null;
  private pos = 0;
  private lastSample = 0;

  constructor(
    private readonly track: MediaStreamTrack,
    readonly codec: AudioCodec,
    private readonly onPacket: (timestamp: number, data: Uint8Array<ArrayBuffer>) => void,
  ) {}

  async start() {
    if (this.codec === "opus") {
      this.encoder = new AudioEncoder({
        output: (chunk) => {
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          this.onPacket(chunk.timestamp, data);
        },
        error: (e) => console.warn("kameroun: audio encoder", e),
      });
      this.encoder.configure(OPUS);
    }
    const Processor = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor }).MediaStreamTrackProcessor;
    if (Processor) {
      this.reader = new Processor({ track: this.track }).readable.getReader();
      void this.readLoop();
    } else {
      this.ctx = new AudioContext({ sampleRate: RATE });
      await loadWorklets(this.ctx);
      const source = this.ctx.createMediaStreamSource(new MediaStream([this.track]));
      const node = new AudioWorkletNode(this.ctx, "kameroun-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      node.port.onmessage = (e) => this.feed(e.data as Float32Array<ArrayBuffer>);
      // The worklet must be in a graph that goes to the destination, else it does not run.
      const silent = this.ctx.createGain();
      silent.gain.value = 0;
      source.connect(node).connect(silent).connect(this.ctx.destination);
      void this.ctx.resume().catch(() => {});
    }
  }

  /** True if the capture cannot run before a tap on the page (no AudioWorklet without it). */
  get blocked(): boolean {
    return this.ctx?.state === "suspended";
  }

  resume() {
    void this.ctx?.resume().catch(() => {});
  }

  private async readLoop() {
    while (!this.stopped && this.reader) {
      const { value, done } = await this.reader.read().catch(() => ({ value: undefined, done: true }));
      if (done || !value) break;
      const mono = new Float32Array(value.numberOfFrames);
      value.copyTo(mono, { planeIndex: 0, format: "f32-planar" });
      const rate = value.sampleRate;
      value.close();
      this.feed(rate === RATE ? mono : this.resample(mono, rate));
    }
  }

  /** Linear resampling to 48 kHz (for a device that captures at 44.1 kHz, for example). */
  private resample(input: Float32Array<ArrayBuffer>, rate: number): Float32Array<ArrayBuffer> {
    const ratio = rate / RATE;
    const out: number[] = [];
    // "pos" is the position of the next output sample in the input block. It can be
    // between -1 and 0: then it starts between the last sample of the previous block and
    // the first sample of this block.
    const at = (k: number) => (k < 0 ? this.lastSample : input[k]);
    while (this.pos < input.length - 1) {
      const j = Math.floor(this.pos);
      const f = this.pos - j;
      out.push(at(j) * (1 - f) + at(j + 1) * f);
      this.pos += ratio;
    }
    this.pos -= input.length;
    this.lastSample = input[input.length - 1] ?? 0;
    return Float32Array.from(out);
  }

  private feed(block: Float32Array<ArrayBuffer>) {
    if (this.stopped || block.length === 0) return;
    const timestamp = Math.round((this.samples / RATE) * 1e6);
    this.samples += block.length;
    if (this.encoder) {
      if (this.encoder.encodeQueueSize > 20) return;
      const data = new AudioData({ format: "f32-planar", sampleRate: RATE, numberOfFrames: block.length, numberOfChannels: 1, timestamp, data: block });
      this.encoder.encode(data);
      data.close();
    } else {
      this.onPacket(timestamp, encodePcm16(block));
    }
  }

  stop() {
    this.stopped = true;
    void this.reader?.cancel().catch(() => {});
    this.reader = null;
    if (this.encoder?.state === "configured") this.encoder.close();
    this.encoder = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

/** 48 kHz float to 16 kHz 16-bit: the mean of each three samples. */
function encodePcm16(block: Float32Array): Uint8Array<ArrayBuffer> {
  const n = Math.floor(block.length / 3);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = (block[3 * i] + block[3 * i + 1] + block[3 * i + 2]) / 3;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  return new Uint8Array(out.buffer);
}

function decodePcm16(data: Uint8Array): Float32Array<ArrayBuffer> {
  const n = Math.floor(data.length / 2);
  const view = new DataView(data.buffer, data.byteOffset, n * 2);
  const out = new Float32Array(n * 3);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const v = view.getInt16(i * 2, true) / 32768;
    out[3 * i] = prev + (v - prev) / 3;
    out[3 * i + 1] = prev + ((v - prev) * 2) / 3;
    out[3 * i + 2] = v;
    prev = v;
  }
  return out;
}

/**
 * Decodes packets and plays them in an audio context (48 kHz). "output" is the node that
 * plays the sound; connect it to the destination, a gain or an analyser.
 */
export class AudioPlayback {
  readonly output: AudioWorkletNode;
  private decoder: AudioDecoder | null = null;

  private constructor(ctx: AudioContext, readonly codec: AudioCodec) {
    this.output = new AudioWorkletNode(ctx, "kameroun-player", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    if (codec === "opus") {
      this.decoder = new AudioDecoder({
        output: (data) => {
          const block = new Float32Array(data.numberOfFrames);
          data.copyTo(block, { planeIndex: 0, format: "f32-planar" });
          data.close();
          this.output.port.postMessage(block, [block.buffer]);
        },
        error: (e) => console.warn("kameroun: audio decoder", e),
      });
      this.decoder.configure({ codec: "opus", sampleRate: RATE, numberOfChannels: 1 });
    }
  }

  static async create(ctx: AudioContext, codec: AudioCodec): Promise<AudioPlayback> {
    await loadWorklets(ctx);
    return new AudioPlayback(ctx, codec);
  }

  push(timestamp: number, data: Uint8Array<ArrayBuffer>) {
    if (this.decoder) {
      if (this.decoder.state !== "configured") return;
      this.decoder.decode(new EncodedAudioChunk({ type: "key", timestamp, data }));
    } else {
      const block = decodePcm16(data);
      this.output.port.postMessage(block, [block.buffer]);
    }
  }

  close() {
    if (this.decoder?.state === "configured") this.decoder.close();
    this.decoder = null;
    this.output.disconnect();
  }
}
