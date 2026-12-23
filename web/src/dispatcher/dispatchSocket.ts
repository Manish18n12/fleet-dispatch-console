import type { DispatchMessage } from "../contract";

export type ConnectionStatus = "connecting" | "live" | "reconnecting";

/** The server sends a ping every 5 s, so this much silence means the link is dead. */
export const SILENCE_LIMIT_MS = 15_000;
const SILENCE_CHECK_MS = 1000;
const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 10_000;

/** Doubles each time up to 10 s. The random part stops many pages reconnecting in the same instant. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);
  return ceiling / 2 + (ceiling / 2) * random();
}

export function dispatchUrl(page: { protocol: string; host: string }, lastEventId: number | null): string {
  const scheme = page.protocol === "https:" ? "wss" : "ws";
  const query = lastEventId === null ? "" : `?last_event_id=${lastEventId}`;
  return `${scheme}://${page.host}/ws/dispatch${query}`;
}

interface Handlers {
  lastEventId: () => number | null;
  onMessage: (message: DispatchMessage) => void;
  onStatus: (status: ConnectionStatus) => void;
}

/** Keeps one /ws/dispatch connection alive until `stop()`. */
export class DispatchSocket {
  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setInterval> | undefined;
  private lastHeardMs = 0;
  private attempt = 0;

  constructor(private handlers: Handlers) {}

  start(): void {
    this.handlers.onStatus("connecting");
    // Waiting one tick lets React StrictMode's mount-unmount-mount open one socket instead of two.
    this.retryTimer = setTimeout(() => this.connect(), 0);
    this.silenceTimer = setInterval(() => this.checkSilence(), SILENCE_CHECK_MS);
  }

  stop(): void {
    clearTimeout(this.retryTimer);
    clearInterval(this.silenceTimer);
    this.dropSocket();
  }

  private connect(): void {
    this.lastHeardMs = Date.now();
    const socket = new WebSocket(dispatchUrl(window.location, this.handlers.lastEventId()));
    socket.onmessage = (event) => this.receive(event.data);
    socket.onclose = () => this.reconnect();
    this.socket = socket;
  }

  private receive(data: unknown): void {
    this.lastHeardMs = Date.now();
    const message = parseMessage(data);
    if (!message) return;
    this.handlers.onMessage(message);
    // Only a snapshot proves the server is really working, so only then forget the failed tries.
    if (message.type === "snapshot") {
      this.attempt = 0;
      this.handlers.onStatus("live");
    }
  }

  private checkSilence(): void {
    if (this.socket && Date.now() - this.lastHeardMs > SILENCE_LIMIT_MS) this.reconnect();
  }

  private reconnect(): void {
    this.dropSocket();
    this.handlers.onStatus("reconnecting");
    this.retryTimer = setTimeout(() => this.connect(), retryDelayMs(this.attempt));
    this.attempt += 1;
  }

  /** Handlers go first: a half-open socket can report its close much later, and that must be ignored. */
  private dropSocket(): void {
    if (!this.socket) return;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.close();
    this.socket = null;
  }
}

function parseMessage(data: unknown): DispatchMessage | null {
  try {
    const message = JSON.parse(String(data));
    return typeof message?.type === "string" ? message : null;
  } catch {
    return null; // one broken message must not stop the map
  }
}
