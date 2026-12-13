/**
 * A WebSocket to the media relay of the server ("/media?ch=<channel>"). It connects again
 * automatically until close() is called. The frames are encrypted before they come here.
 */
export class MediaSocket {
  private ws: WebSocket | null = null;
  private closed = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The time of the last frame that arrived. */
  lastReceive = 0;

  constructor(
    private readonly channel: string,
    private readonly onFrame: (data: ArrayBuffer) => void,
    private readonly onOpen?: () => void,
  ) {
    this.connect();
  }

  get open(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** The bytes that wait in the send buffer of the browser. */
  get buffered(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  send(data: ArrayBuffer): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(data);
    return true;
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  private connect() {
    this.timer = null;
    if (this.closed) return;
    const url = new URL(`/media?ch=${encodeURIComponent(this.channel)}`, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onOpen?.();
    };
    ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return;
      this.lastReceive = Date.now();
      this.onFrame(e.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      this.timer = setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** this.retry++));
    };
  }
}
