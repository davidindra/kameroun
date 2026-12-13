/**
 * The end-to-end cryptography of Kameroun. See docs/ARCHITECTURE.md for the protocol.
 *
 * The signaling server only relays the output of seal(). It does not know the keys, thus it
 * cannot read or change the messages. WebRTC encrypts the media itself (DTLS-SRTP). The
 * sealed signaling messages carry the DTLS fingerprints, thus the server also cannot put
 * itself between the two devices.
 */
import { b64uDecode, b64uEncode, compareBytes, concatBytes, randomBytes } from "./util";

const enc = new TextEncoder();
const dec = new TextDecoder();
const VERSION = "kameroun/v1";

/** The emoji for the safety code. Use 64 items, thus each emoji gives 6 bits. */
const SAFETY_EMOJI = [
  "🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮", "🐷", "🐸", "🐵", "🐔",
  "🐧", "🐦", "🐤", "🦆", "🦉", "🐴", "🦄", "🐝", "🐛", "🦋", "🐌", "🐞", "🐢", "🐍", "🐙", "🐠",
  "🐳", "🐬", "🦀", "🌵", "🌲", "🌴", "🍀", "🍁", "🍄", "🌻", "🌙", "⭐", "🌈", "🔥", "💧", "⛄",
  "🍎", "🍐", "🍋", "🍌", "🍉", "🍇", "🍓", "🍒", "🥕", "🌽", "🍞", "🧀", "🎈", "🎁", "🔔", "⚓",
];

async function hkdfBits(ikm: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: string, bits: number) {
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const out = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, base, bits);
  return new Uint8Array(out);
}

async function hkdfAesKey(ikm: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: string) {
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveKey"]);
  // The key is not extractable: a script cannot read it, it can only use it.
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** The data of one QR code: the room on the signaling server and the key for the room. */
export interface PairingRoom {
  secret: Uint8Array<ArrayBuffer>;
  room: string;
  key: CryptoKey;
}

export function newPairingSecret(): Uint8Array<ArrayBuffer> {
  return randomBytes(32);
}

export async function pairingRoom(secret: Uint8Array<ArrayBuffer>): Promise<PairingRoom> {
  const empty = new Uint8Array(0);
  const room = b64uEncode(await hkdfBits(secret, empty, `${VERSION}/pairing-room`, 128));
  const key = await hkdfAesKey(secret, empty, `${VERSION}/pairing-key`);
  return { secret, room, key };
}

/** A temporary ECDH key pair for one pairing. */
export interface Ephemeral {
  keys: CryptoKeyPair;
  publicKey: Uint8Array<ArrayBuffer>;
}

export async function newEphemeral(): Promise<Ephemeral> {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  return { keys, publicKey };
}

/** The permanent result of a pairing. Both devices calculate the same values. */
export interface PairKeys {
  key: CryptoKey;
  channel: string;
  safetyCode: string;
}

/**
 * Calculates the keys of a pair from the ECDH result. The QR secret is the HKDF salt.
 * Thus a person who only saw the QR code, or who only controls the server, cannot
 * calculate the keys.
 */
export async function derivePair(
  me: Ephemeral,
  peerPublicKey: Uint8Array<ArrayBuffer>,
  secret: Uint8Array<ArrayBuffer>,
): Promise<PairKeys> {
  const peer = await crypto.subtle.importKey("raw", peerPublicKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, me.keys.privateKey, 256));
  const [a, b] = compareBytes(me.publicKey, peerPublicKey) < 0 ? [me.publicKey, peerPublicKey] : [peerPublicKey, me.publicKey];
  const ikm = concatBytes(shared, a, b);
  const key = await hkdfAesKey(ikm, secret, `${VERSION}/pair-key`);
  const channel = b64uEncode(await hkdfBits(ikm, secret, `${VERSION}/pair-channel`, 128));
  const code = await hkdfBits(ikm, secret, `${VERSION}/safety-code`, 32);
  return { key, channel, safetyCode: safetyCode(code) };
}

function safetyCode(bytes: Uint8Array): string {
  const n = (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
  const out: string[] = [];
  for (let i = 3; i >= 0; i--) out.push(SAFETY_EMOJI[(n >> (i * 6)) & 63]);
  return out.join(" ");
}

/**
 * Encrypts and authenticates a message with AES-256-GCM. The channel identifier is the
 * additional data, thus a message for one channel is not valid in a different channel.
 */
export async function seal(key: CryptoKey, channel: string, message: unknown): Promise<string> {
  const iv = randomBytes(12);
  const data = enc.encode(JSON.stringify(message));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(channel) }, key, data);
  return b64uEncode(concatBytes(iv, new Uint8Array(ct)));
}

/** Decrypts a sealed message. Returns null if the message is not valid for this key. */
export async function open<T = Record<string, unknown>>(key: CryptoKey, channel: string, text: string): Promise<T | null> {
  try {
    const bytes = b64uDecode(text);
    if (bytes.length < 12 + 16) return null;
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: enc.encode(channel) },
      key,
      bytes.slice(12),
    );
    const value = JSON.parse(dec.decode(pt));
    return value && typeof value === "object" ? (value as T) : null;
  } catch {
    return null;
  }
}
