/** WebRTC helpers that the camera and the monitor share. */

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
}

export type ControlMessage =
  | { type: "state"; state: CameraState }
  | { type: "torch"; on: boolean }
  | { type: "switch" }
  | { type: "talk"; on: boolean }
  /** The monitor lost relay frames and needs a key frame. */
  | { type: "key" };
