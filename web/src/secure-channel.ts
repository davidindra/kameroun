/**
 * An encrypted message channel between the two devices of a pair. It uses the signaling
 * server only as a relay: each message is sealed with the pair key (see crypto.ts).
 */
import { open, seal } from "./crypto";
import { signaling } from "./signaling";
import type { Pair } from "./store";
import { randomId } from "./util";

export interface Envelope {
  /** The kind of the message, for example "hello", "offer", "answer", "ice". */
  k: string;
  /** The device that sent the message. */
  f: string;
  /** A random message identifier, to ignore a message that the server sends two times. */
  m: string;
  [field: string]: unknown;
}

export class SecureChannel {
  private seen: string[] = [];
  private unsubscribe: (() => void) | null = null;
  private queue = Promise.resolve();

  constructor(
    readonly pair: Pair,
    private readonly deviceId: string,
    private readonly handlers: {
      onMessage(msg: Envelope): void;
      onPresence(others: number): void;
    },
  ) {}

  start() {
    this.unsubscribe = signaling.subscribe(this.pair.channel, {
      // Decrypt in a queue, thus the messages keep their order (offer before ICE).
      onMessage: (data) => {
        this.queue = this.queue.then(() => this.receive(data));
      },
      onPresence: (n) => this.handlers.onPresence(n),
    });
  }

  stop() {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private async receive(data: string) {
    const msg = await open<Envelope>(this.pair.key, this.pair.channel, data);
    // A message that is not valid comes from somebody without the key: ignore it.
    if (!msg || typeof msg.k !== "string" || typeof msg.m !== "string") return;
    if (msg.f === this.deviceId || this.seen.includes(msg.m)) return;
    this.seen.push(msg.m);
    if (this.seen.length > 200) this.seen.shift();
    try {
      this.handlers.onMessage(msg);
    } catch (e) {
      console.error("kameroun: message handler failed", e);
    }
  }

  async send(kind: string, body: Record<string, unknown> = {}): Promise<boolean> {
    const envelope: Envelope = { ...body, k: kind, f: this.deviceId, m: randomId(9) };
    return signaling.publish(this.pair.channel, await seal(this.pair.key, this.pair.channel, envelope));
  }
}
