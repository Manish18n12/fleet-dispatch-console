/** Gives jsdom the two browser features it lacks: IndexedDB, and a WebSocket that works with its events. */
import "fake-indexeddb/auto";
import { WebSocket as NodeWebSocket } from "ws";

class TestWebSocket extends NodeWebSocket {
  constructor(url: string) {
    super(url);
    // Node throws on an unhandled socket error; a browser only fires `close` after it.
    this.on("error", () => {});
  }
}

globalThis.WebSocket = TestWebSocket as unknown as typeof WebSocket;
