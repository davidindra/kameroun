/**
 * Video quality presets. The monitor selects a preset for each camera. All presets with video
 * keep 1080p if the camera and the connection can do it: a lower quality reduces the frame
 * rate and the bit rate, not the resolution (decision of David, 2026-12-13).
 */

export type QualityPreset = "high" | "normal" | "saver" | "audio";

export const QUALITY_PRESETS: QualityPreset[] = ["high", "normal", "saver", "audio"];
export const DEFAULT_QUALITY: QualityPreset = "normal";

export interface QualityLimits {
  /** Frames each second. */
  fps: number;
  /** The maximum bit rate of WebRTC (bits each second). */
  webrtcMax: number;
  /** The maximum bit rate of the media relay (bits each second). */
  relayMax: number;
  video: boolean;
}

export const LIMITS: Record<QualityPreset, QualityLimits> = {
  high: { fps: 30, webrtcMax: 6_000_000, relayMax: 3_000_000, video: true },
  normal: { fps: 20, webrtcMax: 2_500_000, relayMax: 1_500_000, video: true },
  saver: { fps: 8, webrtcMax: 600_000, relayMax: 500_000, video: true },
  audio: { fps: 0, webrtcMax: 0, relayMax: 0, video: false },
};

/** The maximum resolution (the short side of the image). The monitor selects it for each camera. */
export const MAX_HEIGHTS = [1080, 720, 480] as const;
export type MaxHeight = (typeof MAX_HEIGHTS)[number];
export const DEFAULT_HEIGHT: MaxHeight = 1080;

export function isMaxHeight(v: unknown): v is MaxHeight {
  return typeof v === "number" && (MAX_HEIGHTS as readonly number[]).includes(v);
}

export function isPreset(v: unknown): v is QualityPreset {
  return typeof v === "string" && (QUALITY_PRESETS as string[]).includes(v);
}

/** The target of the relay video encoder. */
export interface VideoTarget {
  bitrate: number;
  fps: number;
  /** The maximum height. The encoder does not make the image larger than the camera image. */
  height: number;
}

/** The lowest bit rate of the relay adaptation. */
export const RELAY_MIN_BITRATE = 120_000;

/**
 * Calculates the encoder target from the bit rate that the adaptation allows. The resolution
 * stays 1080p down to 300 kbit/s; below that, 1080p has too few bits for each frame.
 * The frame rate goes down first.
 */
export function relayTarget(preset: QualityPreset, bitrate: number, maxHeight: MaxHeight = DEFAULT_HEIGHT): VideoTarget {
  const limits = LIMITS[preset];
  const ratio = bitrate / limits.relayMax;
  let fps = limits.fps;
  if (ratio < 0.25) fps = Math.min(fps, 5);
  else if (ratio < 0.5) fps = Math.max(5, Math.round(fps / 2));
  const height = bitrate >= 300_000 ? 1080 : bitrate >= 180_000 ? 720 : 540;
  return { bitrate: Math.round(bitrate), fps, height: Math.min(height, maxHeight) };
}

/**
 * The bit rate adaptation of the media relay for one monitor (AIMD: a fast decrease at
 * congestion, a slow increase when the connection is good).
 */
export class RelayRate {
  rate: number;
  private good = 0;
  private lastDown = 0;

  constructor(public preset: QualityPreset) {
    this.rate = LIMITS[preset].relayMax * 0.6;
  }

  setPreset(preset: QualityPreset) {
    this.preset = preset;
    this.rate = Math.min(Math.max(this.rate, LIMITS[preset].relayMax * 0.6), LIMITS[preset].relayMax);
  }

  /**
   * Call this each second. "congested" is true if frames were dropped, the send buffer is
   * full or the monitor lost frames. Returns true if the rate changed.
   */
  update(congested: boolean, idle: boolean, now = Date.now()): boolean {
    const max = LIMITS[this.preset].relayMax;
    if (!max) return false;
    if (congested) {
      this.good = 0;
      if (now - this.lastDown < 1500) return false;
      this.lastDown = now;
      const next = Math.max(RELAY_MIN_BITRATE, this.rate * 0.7);
      const changed = next !== this.rate;
      this.rate = next;
      return changed;
    }
    if (!idle) return false;
    if (++this.good < 3) return false;
    this.good = 0;
    const next = Math.min(max, this.rate * 1.15);
    const changed = next !== this.rate;
    this.rate = next;
    return changed;
  }
}
