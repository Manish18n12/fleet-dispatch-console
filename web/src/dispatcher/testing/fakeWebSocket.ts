import type { DispatchMessage } from "../../contract";

/** Stands in for the browser's WebSocket, so a test decides what the server does. */
export class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  static get latest(): FakeWebSocket {
    return FakeWebSocket.all[FakeWebSocket.all.length - 1];
  }

  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closedByPage = false;

  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }

  close(): void {
    this.closedByPage = true;
  }

  serverSends(message: DispatchMessage | string): void {
    this.onmessage?.({ data: typeof message === "string" ? message : JSON.stringify(message) });
  }

  serverCloses(): void {
    this.onclose?.();
  }
}
