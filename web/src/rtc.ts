/** WebRTC helpers that the camera and the monitor share. */

interface IceResponse {
  iceServers: { urls: string[]; username?: string; credential?: string }[];
  expiresAt: number;
}

let cached: { config: RTCConfiguration; until: number } | null = null;

/** The debug parameter "?relay=1" forces the TURN relay, to test the internet path. */
export const forceRelay = new URLSearchParams(location.search).get("relay") === "1";

/** Gets the STUN and TURN servers. The TURN credentials are temporary (see the server). */
export async function iceConfig(): Promise<RTCConfiguration> {
  if (cached && Date.now() < cached.until) return cached.config;
  try {
    const r = await fetch("/api/ice", { cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    const data = (await r.json()) as IceResponse;
    const config: RTCConfiguration = {
      // Give no "username" to a STUN server: the browser would convert null to "null".
      iceServers: data.iceServers.map((s) => (s.username ? { urls: s.urls, username: s.username, credential: s.credential } : { urls: s.urls })),
      iceTransportPolicy: forceRelay ? "relay" : "all",
    };
    // Get new credentials one hour before the old credentials expire.
    cached = { config, until: Math.min(data.expiresAt * 1000 - 3_600_000, Date.now() + 6 * 3_600_000) };
    return config;
  } catch (e) {
    console.warn("kameroun: no ICE servers, only direct connections are possible", e);
    return { iceServers: [] };
  }
}

export type PathKind = "direct" | "relay";

/** Tells if the media goes directly between the devices or through the TURN relay. */
export async function pathKind(pc: RTCPeerConnection): Promise<PathKind | null> {
  const stats = await pc.getStats();
  let pairId: string | undefined;
  stats.forEach((s) => {
    if (s.type === "transport" && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
  });
  if (!pairId) {
    stats.forEach((s) => {
      if (s.type === "candidate-pair" && s.state === "succeeded" && s.nominated) pairId ??= s.id;
    });
  }
  const pair = pairId ? stats.get(pairId) : undefined;
  if (!pair) return null;
  const local = stats.get(pair.localCandidateId);
  const remote = stats.get(pair.remoteCandidateId);
  return local?.candidateType === "relay" || remote?.candidateType === "relay" ? "relay" : "direct";
}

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
  | { type: "talk"; on: boolean };
