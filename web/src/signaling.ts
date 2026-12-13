/**
 * The connection to the signaling server. The server relays opaque strings between the
 * members of a channel and tells each member how many other members are present.
 * The connection reconnects automatically and subscribes to all channels again.
 */

export interface ChannelHandler {
  onMessage?(data: string): void;
  /** The number of other members in the channel. */
  onPresence?(others: number): void;
}

export type SignalingState = "connecting" | "open" | "closed";

class Signaling {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<ChannelHandler>>();
  private stateListeners = new Set<(s: SignalingState) => void>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  private wanted = false;
  private holds = 0;
  state: SignalingState = "closed";

  private setState(s: SignalingState) {
    if (this.state === s) return;
    this.state = s;
    this.stateListeners.forEach((fn) => fn(s));
  }

  onState(fn: (s: SignalingState) => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  /** Subscribes to a channel. Returns a function that removes the subscription. */
  subscribe(channel: string, handler: ChannelHandler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      this.send({ t: "sub", ch: [channel] });
    }
    set.add(handler);
    this.ensure();
    return () => {
      const s = this.handlers.get(channel);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) {
        this.handlers.delete(channel);
        this.send({ t: "unsub", ch: [channel] });
      }
      if (this.handlers.size === 0 && this.holds === 0) this.close();
    };
  }

  /**
   * Keeps the connection open while a page is visible, also without subscriptions. Thus the
   * state dot is correct and the first subscription is fast. Returns the release function.
   */
  hold(): () => void {
    this.holds++;
    this.ensure();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      if (this.handlers.size === 0 && this.holds === 0) this.close();
    };
  }

  publish(channel: string, data: string): boolean {
    return this.send({ t: "pub", ch: channel, d: data });
  }

  private send(msg: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private ensure() {
    this.wanted = true;
    if (this.ws || this.timer) return;
    this.connect();
  }

  /** Connects again at once, for example when the network comes back. */
  kick() {
    if (!this.wanted) return;
    if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastPong < 40_000) return;
    this.ws?.close();
    this.ws = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.retry = 0;
    this.connect();
  }

  private connect() {
    this.timer = null;
    const url = new URL("/ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.setState("connecting");
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastPong = Date.now();
      this.setState("open");
      if (this.handlers.size) ws.send(JSON.stringify({ t: "sub", ch: [...this.handlers.keys()] }));
      this.pingTimer = setInterval(() => {
        // A mobile network can drop a connection without a close event.
        if (Date.now() - this.lastPong > 45_000) ws.close();
        else this.send({ t: "ping" });
      }, 15_000);
    };
    ws.onmessage = (e) => {
      let msg: { t?: string; ch?: string; d?: string; n?: number };
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.t === "pong") {
        this.lastPong = Date.now();
        return;
      }
      const set = msg.ch ? this.handlers.get(msg.ch) : undefined;
      if (!set) return;
      for (const handler of [...set]) {
        if (msg.t === "msg" && typeof msg.d === "string") handler.onMessage?.(msg.d);
        else if (msg.t === "presence" && typeof msg.n === "number") handler.onPresence?.(msg.n);
      }
    };
    ws.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.ws !== ws) return;
      this.ws = null;
      this.setState("closed");
      // The other members are not visible while there is no connection.
      for (const set of this.handlers.values()) set.forEach((h) => h.onPresence?.(0));
      if (!this.wanted) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++) * (0.75 + Math.random() / 2);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  private close() {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.setState("closed");
  }
}

export const signaling = new Signaling();

addEventListener("online", () => signaling.kick());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") signaling.kick();
});
