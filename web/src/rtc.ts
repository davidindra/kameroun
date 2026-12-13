/** WebRTC helpers that the camera and the monitor share. */
import { DEFAULT_HEIGHT, LIMITS, type MaxHeight, type QualityPreset } from "./quality";

/**
 * The WebRTC configuration. Kameroun uses no STUN or TURN server: WebRTC connects directly
 * (in the same network, or with IPv6). Else the media goes through the media relay of the
 * server (see relay.ts), which needs only HTTPS.
 */
export const rtcConfig: RTCConfiguration = { iceServers: [] };

/** The debug parameter "?server=1" makes the monitor use the media relay at once. */
export const forceServer = new URLSearchParams(location.search).get("server") === "1";

/** "direct": WebRTC between the devices. "server": the media relay of the server. */
export type PathKind = "direct" | "server";

/**
 * Keeps ICE candidates until the remote description is set. The candidates can arrive
 * before the offer or the answer is processed.
 */
export class CandidateQueue {
  private queue: RTCIceCandidateInit[] = [];
  constructor(private readonly pc: RTCPeerConnection) {}

  async add(c: RTCIceCandidateInit) {
    if (!this.pc.remoteDescription) this.queue.push(c);
    else await this.pc.addIceCandidate(c).catch((e) => console.warn("kameroun: ICE candidate refused", e));
  }

  async flush() {
    const list = this.queue;
    this.queue = [];
    for (const c of list) await this.add(c);
  }
}

/** The messages on the "control" data channel, which is encrypted by WebRTC (DTLS). */
export interface CameraState {
  torch?: boolean;
  /** The camera can switch on the torch now. */
  torchAvailable?: boolean;
  /** The device has more than one camera. */
  canSwitch?: boolean;
  /** A parent talks now: the camera plays the sound. */
  talking?: boolean;
  /** The camera device cannot play the sound of the parent before a tap on its screen. */
  audioBlocked?: boolean;
  /** The battery of the camera device, if the browser tells it (not Safari and Firefox). */
  battery?: { level: number; charging: boolean };
}

export type ControlMessage =
  | { type: "state"; state: CameraState }
  | { type: "torch"; on: boolean }
  | { type: "switch" }
  | { type: "talk"; on: boolean }
  /** The monitor lost relay frames and needs a key frame. */
  | { type: "key" }
  /** The monitor asks for the camera state (the relay socket of the monitor is open now). */
  | { type: "get-state" }
  /** The monitor selected a different video quality (see quality.ts). */
  | { type: "quality"; preset: QualityPreset; height?: MaxHeight };

/**
 * Applies a quality preset to the video sender of a WebRTC connection. WebRTC adapts the bit
 * rate itself. "maintain-resolution" tells it to keep 1080p and to reduce the frame rate when
 * the network or the processor is too slow.
 */
export async function applyQuality(pc: RTCPeerConnection, preset: QualityPreset, maxHeight: MaxHeight = DEFAULT_HEIGHT) {
  const sender = pc.getSenders().find((x) => x.track?.kind === "video");
  if (!sender) return;
  const limits = LIMITS[preset];
  const params = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
  if (!params.encodings?.length) return;
  params.degradationPreference = "maintain-resolution";
  const e = params.encodings[0];
  e.active = limits.video;
  if (limits.video) {
    e.maxBitrate = limits.webrtcMax;
    e.maxFramerate = limits.fps;
    // The maximum resolution applies to the short side, thus portrait and landscape are the same.
    const settings = sender.track?.getSettings();
    const short = settings?.width && settings.height ? Math.min(settings.width, settings.height) : maxHeight;
    e.scaleResolutionDownBy = Math.max(1, short / maxHeight);
  }
  try {
    await sender.setParameters(params);
  } catch (err) {
    // Some browsers do not know all parameters. Try again without the preference.
    try {
      delete params.degradationPreference;
      await sender.setParameters(params);
    } catch {
      console.warn("kameroun: quality not applied", err);
    }
  }
}
