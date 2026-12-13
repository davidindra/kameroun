/**
 * End-to-end encryption of the media frames that go through the media relay of the server.
 *
 * The camera makes a random AES-256-GCM key for each relay session and sends it to the
 * monitor in a sealed signaling message (see secure-channel.ts). Each frame has its own IV:
 * one byte for the direction and a 64-bit counter. Thus an IV is never used two times, and the
 * receiver refuses a frame that the relay sends again, sends back, or sends from a different
 * session.
 *
 * Frame on the wire:  iv (12 bytes) | AES-GCM(kind (1) | timestamp µs (float64) | data)
 */
import { b64uDecode, b64uEncode, randomBytes } from "./util";

export const Kind = { VideoKey: 1, VideoDelta: 2, Audio: 3, Control: 4 } as const;
export type FrameKind = (typeof Kind)[keyof typeof Kind];

export const Direction = { CameraToMonitor: 1, MonitorToCamera: 2 } as const;
export type FrameDirection = (typeof Direction)[keyof typeof Direction];

export interface Frame {
  kind: FrameKind;
  timestamp: number;
  data: Uint8Array<ArrayBuffer>;
}

const enc = new TextEncoder();

export async function newMediaKey(): Promise<{ key: CryptoKey; raw: string }> {
  const raw = randomBytes(32);
  return { key: await importMediaKey(b64uEncode(raw)), raw: b64uEncode(raw) };
}

export function importMediaKey(raw: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", b64uDecode(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

function aad(channel: string, sid: string) {
  return enc.encode(`kameroun/v1/media|${channel}|${sid}`);
}

/** Encrypts the frames of one direction. Call seal() in the send order. */
export class FrameSealer {
  private counter = 0n;
  private readonly aad: Uint8Array<ArrayBuffer>;

  constructor(
    private readonly key: CryptoKey,
    channel: string,
    sid: string,
    private readonly direction: FrameDirection,
  ) {
    this.aad = aad(channel, sid);
  }

  async seal(frame: Frame): Promise<ArrayBuffer> {
    const iv = new Uint8Array(12);
    iv[0] = this.direction;
    new DataView(iv.buffer).setBigUint64(4, this.counter++);
    const plain = new Uint8Array(9 + frame.data.length);
    plain[0] = frame.kind;
    new DataView(plain.buffer).setFloat64(1, frame.timestamp);
    plain.set(frame.data, 9);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: this.aad }, this.key, plain));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out.buffer;
  }
}

/** Decrypts the frames of one direction. Call open() in the receive order. */
export class FrameOpener {
  private last = -1n;
  private readonly aad: Uint8Array<ArrayBuffer>;

  constructor(
    private readonly key: CryptoKey,
    channel: string,
    sid: string,
    private readonly direction: FrameDirection,
  ) {
    this.aad = aad(channel, sid);
  }

  /**
   * Returns the frame, or null if it is not valid. "gap" is true if frames are missing
   * before this frame (the relay drops frames when a connection is too slow).
   */
  async open(data: ArrayBuffer): Promise<(Frame & { gap: boolean }) | null> {
    if (data.byteLength < 12 + 9 + 16) return null;
    const iv = new Uint8Array(data, 0, 12);
    if (iv[0] !== this.direction) return null;
    const counter = new DataView(data, 0, 12).getBigUint64(4);
    if (counter <= this.last) return null;
    let plain: Uint8Array<ArrayBuffer>;
    try {
      plain = new Uint8Array(
        await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv.slice(), additionalData: this.aad }, this.key, new Uint8Array(data, 12)),
      );
    } catch {
      return null;
    }
    const gap = this.last >= 0n && counter !== this.last + 1n;
    this.last = counter;
    const kind = plain[0] as FrameKind;
    const timestamp = new DataView(plain.buffer).getFloat64(1);
    return { kind, timestamp, data: plain.subarray(9), gap };
  }
}
