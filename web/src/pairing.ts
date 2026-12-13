/**
 * Pairing with a QR code. One device shows the QR code (the host), the other device scans
 * it (the guest). The QR code contains a link with a random secret in the URL fragment.
 * The browser never sends the fragment to the server.
 *
 * Messages in the pairing room (all sealed with the key from the secret):
 *   guest -> host:  join   { id, pub, name }
 *   host  -> guest: accept { id, pub, name, to }
 *   guest -> host:  done   { id, to }
 * Then both devices calculate the pair keys from ECDH and the secret (see crypto.ts).
 */
import { derivePair, newEphemeral, newPairingSecret, open, pairingRoom, seal, type Ephemeral, type PairingRoom } from "./crypto";
import { signaling } from "./signaling";
import { getSettings, savePair, type Pair, type Role } from "./store";
import { b64uDecode, b64uEncode, sleep } from "./util";

/** A QR code is valid for this time. Then the host makes a new one. */
export const PAIRING_TTL_MS = 10 * 60 * 1000;

interface PairingMessage {
  k: "join" | "accept" | "done";
  id: string;
  pub?: string;
  name?: string;
  to?: string;
}

export const otherRole = (r: Role): Role => (r === "camera" ? "monitor" : "camera");

/** Makes the pairing link. "r" is the role of the host ("c" or "m"). */
export function pairingLink(secret: Uint8Array, hostRole: Role): string {
  const url = new URL("/pair", location.origin);
  url.hash = `k=${b64uEncode(secret)}&r=${hostRole === "camera" ? "c" : "m"}`;
  return url.toString();
}

/** Reads a pairing link. Returns null if the text is not a pairing link of this site. */
export function parsePairingLink(text: string): { secret: Uint8Array<ArrayBuffer>; hostRole: Role } | null {
  let url: URL;
  try {
    url = new URL(text, location.origin);
  } catch {
    return null;
  }
  if (url.origin !== location.origin || url.pathname !== "/pair") return null;
  const params = new URLSearchParams(url.hash.slice(1));
  const k = params.get("k");
  const r = params.get("r");
  if (!k || (r !== "c" && r !== "m")) return null;
  try {
    const secret = b64uDecode(k);
    if (secret.length !== 32) return null;
    return { secret, hostRole: r === "c" ? "camera" : "monitor" };
  } catch {
    return null;
  }
}

/** The host side: one QR code that is valid until one device pairs or the time ends. */
export class PairingHost {
  readonly link: string;
  readonly expires = Date.now() + PAIRING_TTL_MS;
  private unsubscribe: (() => void) | null = null;
  private finished = false;

  private constructor(
    private readonly room: PairingRoom,
    private readonly me: Ephemeral,
    private readonly role: Role,
    private readonly name: string,
    private readonly onPaired: (pair: Pair) => void,
  ) {
    this.link = pairingLink(room.secret, role);
  }

  static async create(role: Role, name: string, onPaired: (pair: Pair) => void): Promise<PairingHost> {
    const room = await pairingRoom(newPairingSecret());
    const host = new PairingHost(room, await newEphemeral(), role, name, onPaired);
    host.unsubscribe = signaling.subscribe(room.room, { onMessage: (d) => void host.receive(d) });
    return host;
  }

  private async receive(data: string) {
    if (this.finished) return;
    const msg = await open<PairingMessage>(this.room.key, this.room.room, data);
    if (!msg || typeof msg.id !== "string") return;
    const { deviceId } = await getSettings();
    if (msg.id === deviceId) return;

    if (msg.k === "join" && typeof msg.pub === "string") {
      const reply: PairingMessage = { k: "accept", id: deviceId, pub: b64uEncode(this.me.publicKey), name: this.name, to: msg.id };
      signaling.publish(this.room.room, await seal(this.room.key, this.room.room, reply));
      this.pending.set(msg.id, msg);
    } else if (msg.k === "done" && msg.to === deviceId) {
      const join = this.pending.get(msg.id);
      if (!join?.pub) return;
      this.finished = true;
      this.stop();
      const keys = await derivePair(this.me, b64uDecode(join.pub), this.room.secret);
      const pair: Pair = {
        channel: keys.channel,
        role: this.role,
        peerId: join.id,
        peerName: cleanName(join.name),
        key: keys.key,
        safetyCode: keys.safetyCode,
        created: Date.now(),
      };
      await savePair(pair);
      this.onPaired(pair);
    }
  }

  private pending = new Map<string, PairingMessage>();

  stop() {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}

export function cleanName(name: unknown): string {
  return typeof name === "string" ? name.trim().slice(0, 40) : "";
}

/**
 * The guest side: pairs with the device that shows the QR code. The guest sends "join"
 * again and again until the host answers, because the host can be offline for a moment.
 */
export async function pairAsGuest(
  secret: Uint8Array<ArrayBuffer>,
  hostRole: Role,
  name: string,
  signal?: AbortSignal,
): Promise<Pair> {
  const room = await pairingRoom(secret);
  const me = await newEphemeral();
  const { deviceId } = await getSettings();
  let accept: PairingMessage | null = null;
  let wake: () => void = () => {};

  const unsubscribe = signaling.subscribe(room.room, {
    onMessage: async (data) => {
      const msg = await open<PairingMessage>(room.key, room.room, data);
      if (msg?.k === "accept" && msg.to === deviceId && typeof msg.pub === "string" && typeof msg.id === "string") {
        accept ??= msg;
        wake();
      }
    },
    onPresence: (n) => n > 0 && wake(),
  });
  try {
    const join: PairingMessage = { k: "join", id: deviceId, pub: b64uEncode(me.publicKey), name };
    const started = Date.now();
    while (!accept) {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (Date.now() - started > 60_000) throw new Error("timeout");
      signaling.publish(room.room, await seal(room.key, room.room, join));
      await Promise.race([new Promise<void>((r) => (wake = r)), sleep(2000)]);
      if (!accept) await sleep(150);
    }
    const host = accept as PairingMessage;
    if (host.id === deviceId) throw new Error("self");
    const keys = await derivePair(me, b64uDecode(host.pub!), secret);
    const done: PairingMessage = { k: "done", id: deviceId, to: host.id };
    // Send "done" more than one time: if the host does not get it, it does not save the pair.
    for (let i = 0; i < 3; i++) {
      signaling.publish(room.room, await seal(room.key, room.room, done));
      await sleep(300);
    }
    const pair: Pair = {
      channel: keys.channel,
      role: otherRole(hostRole),
      peerId: host.id,
      peerName: cleanName(host.name),
      key: keys.key,
      safetyCode: keys.safetyCode,
      created: Date.now(),
    };
    await savePair(pair);
    return pair;
  } finally {
    unsubscribe();
  }
}
