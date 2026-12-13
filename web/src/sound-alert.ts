/**
 * The sound alert: the monitor examines the sound level of each camera and alerts the parent
 * when the sound is loud for some time (for example when the baby cries). The monitor does
 * this, not the camera, thus it works the same with WebRTC and with the media relay.
 */

export type AlertLevel = "off" | "sensitive" | "normal" | "loud";
export const ALERT_LEVELS: AlertLevel[] = ["sensitive", "normal", "loud", "off"];
export const DEFAULT_ALERT: AlertLevel = "normal";

/** The threshold in dBFS (RMS). The camera uses automatic gain control, thus these are rough values. */
export const THRESHOLD_DB: Record<Exclude<AlertLevel, "off">, number> = {
  sensitive: -42,
  normal: -32,
  loud: -22,
};

/** The meter shows -60 dB to 0 dB. */
export const METER_FLOOR_DB = -60;

export function isAlertLevel(v: unknown): v is AlertLevel {
  return typeof v === "string" && ["off", "sensitive", "normal", "loud"].includes(v);
}

/** The RMS level of samples from an AnalyserNode (bytes, 128 is zero) in dBFS. */
export function rmsDb(samples: Uint8Array): number {
  let sum = 0;
  for (const v of samples) {
    const x = (v - 128) / 128;
    sum += x * x;
  }
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(METER_FLOOR_DB, 20 * Math.log10(rms)) : METER_FLOOR_DB;
}

/** The position of a level on the meter, 0 to 1. */
export const meterPosition = (db: number) => Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / -METER_FLOOR_DB));

/** The detector gets one sample each 100 ms. */
export const SAMPLE_MS = 100;
/** The window: 2 s. */
const WINDOW = 20;
/** The sound must be loud in this part of the window: a door or a cough does not cause an alert. */
const LOUD_SAMPLES = 10;
/** No new alert for the same camera in this time. */
const COOLDOWN_MS = 30_000;

export class SoundDetector {
  private window: boolean[] = [];
  private lastAlert = -Infinity;

  /**
   * Adds one level sample. Returns true when an alert must start. "ignore" is true while the
   * parent talks: the camera plays the voice of the parent, and the microphone hears it.
   */
  push(db: number, level: AlertLevel, ignore: boolean, now = Date.now()): boolean {
    if (level === "off" || ignore) {
      this.window = [];
      return false;
    }
    this.window.push(db >= THRESHOLD_DB[level]);
    if (this.window.length > WINDOW) this.window.shift();
    if (now - this.lastAlert < COOLDOWN_MS) return false;
    if (this.window.filter(Boolean).length < LOUD_SAMPLES) return false;
    this.lastAlert = now;
    this.window = [];
    return true;
  }
}
