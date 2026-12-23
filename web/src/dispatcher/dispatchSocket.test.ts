import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchMessage } from "../contract";
import { DispatchSocket, dispatchUrl, retryDelayMs, SILENCE_LIMIT_MS } from "./dispatchSocket";
import { FakeWebSocket } from "./testing/fakeWebSocket";

const SNAPSHOT: DispatchMessage = { type: "snapshot", last_event_id: 7, drivers: [], orders: [], incidents: [] };

let lastEventId: number | null;
const onMessage = vi.fn();
const onStatus = vi.fn();
let socket: DispatchSocket;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.spyOn(Math, "random").mockReturnValue(1); // the longest wait for each try
  FakeWebSocket.all = [];
  lastEventId = null;
  onMessage.mockReset();
  onStatus.mockReset();
  socket = new DispatchSocket({ lastEventId: () => lastEventId, onMessage, onStatus });
});

afterEach(() => {
  socket.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function connect() {
  socket.start();
  vi.advanceTimersByTime(0);
  FakeWebSocket.latest.serverSends(SNAPSHOT);
}

describe("reconnect wait", () => {
  it("doubles, stops at 10 s, and has a random half", () => {
    expect([0, 1, 2, 3, 4, 5, 50].map((n) => retryDelayMs(n, () => 1))).toEqual([
      500, 1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
    expect(retryDelayMs(2, () => 0)).toBe(1000);
  });
});

describe("address", () => {
  it("sends last_event_id only when there is one, also when it is 0", () => {
    const page = { protocol: "http:", host: "localhost:5173" };
    expect(dispatchUrl(page, null)).toBe("ws://localhost:5173/ws/dispatch");
    expect(dispatchUrl(page, 0)).toBe("ws://localhost:5173/ws/dispatch?last_event_id=0");
    expect(dispatchUrl({ ...page, protocol: "https:" }, 9)).toMatch(/^wss:.*last_event_id=9$/);
  });
});

describe("DispatchSocket", () => {
  it("is live only after the snapshot", () => {
    socket.start();
    vi.advanceTimersByTime(0);
    FakeWebSocket.latest.serverSends({ type: "ping" });
    expect(onStatus).toHaveBeenLastCalledWith("connecting");
    FakeWebSocket.latest.serverSends(SNAPSHOT);
    expect(onStatus).toHaveBeenLastCalledWith("live");
  });

  it("reconnects by itself and asks for what it missed", () => {
    connect();
    lastEventId = 42;
    FakeWebSocket.latest.serverCloses();
    expect(onStatus).toHaveBeenLastCalledWith("reconnecting");
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(FakeWebSocket.latest.url).toContain("last_event_id=42");
    FakeWebSocket.latest.serverSends(SNAPSHOT);
    expect(onStatus).toHaveBeenLastCalledWith("live");
  });

  it("waits longer after each failure and starts over once live", () => {
    connect();
    FakeWebSocket.latest.serverCloses();
    vi.advanceTimersByTime(500);
    FakeWebSocket.latest.serverCloses();
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.all).toHaveLength(3);
    FakeWebSocket.latest.serverSends(SNAPSHOT);
    FakeWebSocket.latest.serverCloses();
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.all).toHaveLength(4);
  });

  it("notices a half-open connection after 15 s of silence", () => {
    connect();
    const dead = FakeWebSocket.latest;
    vi.advanceTimersByTime(SILENCE_LIMIT_MS);
    expect(onStatus).toHaveBeenLastCalledWith("live");
    vi.advanceTimersByTime(1000);
    expect(onStatus).toHaveBeenLastCalledWith("reconnecting");
    expect(dead.closedByPage).toBe(true);
    dead.serverCloses(); // the late close of the dead socket must not start a second reconnect
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.all).toHaveLength(2);
  });

  it("stays connected when only pings come", () => {
    connect();
    for (let i = 0; i < 12; i += 1) {
      vi.advanceTimersByTime(5000);
      FakeWebSocket.latest.serverSends({ type: "ping" });
    }
    expect(FakeWebSocket.all).toHaveLength(1);
  });

  it("ignores a message it cannot read and carries on", () => {
    connect();
    onMessage.mockReset();
    ["{broken", "null", "[]", '{"no":"type"}'].forEach((text) => FakeWebSocket.latest.serverSends(text));
    expect(onMessage).not.toHaveBeenCalled();
    FakeWebSocket.latest.serverSends({ type: "ping" });
    expect(onMessage).toHaveBeenCalledOnce();
  });

  it("opens one socket when React mounts, unmounts and mounts again", () => {
    socket.start();
    socket.stop();
    socket.start();
    vi.advanceTimersByTime(0);
    expect(FakeWebSocket.all).toHaveLength(1);
  });

  it("does not reconnect after stop", () => {
    connect();
    FakeWebSocket.latest.serverCloses();
    socket.stop();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.all).toHaveLength(1);
  });
});
