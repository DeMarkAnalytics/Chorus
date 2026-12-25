import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { SlackProvider } from "../providers/slack/adapter";
import { SocketWatchdog } from "../watchdog";

class TestSocket extends EventEmitter {
  constructor(private readonly fail: boolean) { super(); }

  start = vi.fn(async () => {
    if (this.fail) throw new Error("Handshake failed");
    this.emit("connected");
  });
  disconnect = vi.fn(async () => { this.emit("disconnected"); });
}

function fixture(failedClients = new Set<number>()) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  const sockets: TestSocket[] = [];
  const notify = vi.fn();
  const setConnected = vi.fn();
  const provider = new SlackProvider({
    appToken: "test-app", botToken: "test-bot", subscribe: vi.fn(),
    createSocket: () => {
      const socket = new TestSocket(failedClients.has(sockets.length));
      sockets.push(socket);
      return socket;
    },
    webOptions: {
      fetch: async () => Response.json({ ok: true, user_id: "UBOT", team_id: "TLOCAL", channel: "C123", ts: "1765850000.000001" }),
    },
  });
  return { provider, sockets, notify, setConnected, watchdog: new SocketWatchdog(provider, setConnected, notify) };
}

afterEach(() => vi.useRealTimers());

it("replaces the socket after twenty errors in five minutes and leaves successful outbound posts independent", async () => {
  const { watchdog, provider, sockets, notify, setConnected } = fixture();
  try {
    await watchdog.tick();
    const original = sockets[0];
    original.emit("error", new Error("Expired BrokenPipe"));
    vi.setSystemTime(300_001);
    for (let i = 0; i < 19; i++) original.emit("error", new Error("BrokenPipe"));
    await watchdog.tick();
    expect(watchdog.snapshot().errorCount).toBe(19);
    expect(sockets).toHaveLength(1);

    original.emit("error", new Error("BrokenPipe"));
    expect(watchdog.snapshot()).toMatchObject({ state: "unhealthy", connected: false, errorCount: 20 });
    await provider.send({ destination: { channel: "C123" }, text: "Outbound still works" });
    expect(provider.health().lastOutbound?.ok).toBe(true);
    expect(notify.mock.calls).toEqual([["unhealthy"]]);

    await watchdog.tick();
    expect(original.disconnect).toHaveBeenCalledOnce();
    expect(original.start).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
    expect(sockets[1]).not.toBe(original);
    expect(setConnected.mock.calls).toEqual([[true], [false], [true]]);
    expect(watchdog.snapshot()).toMatchObject({ lastRebuildAt: new Date(300_001), state: "unhealthy" });
    vi.setSystemTime(330_001);
    await watchdog.tick();
    expect(watchdog.snapshot().state).toBe("healthy");
    expect(notify.mock.calls).toEqual([["unhealthy"], ["recovered"]]);
  } finally {
    await watchdog.stop();
  }
});

it("rebuilds immediately when the third consecutive short session ends", async () => {
  const { watchdog, sockets, notify } = fixture();
  try {
    await watchdog.tick();
    for (let index = 0; index < 3; index++) {
      const disconnectedAt = Date.now() + 1_000;
      vi.setSystemTime(disconnectedAt);
      sockets[index].emit("disconnected");
      if (index < 2) {
        expect(watchdog.tick()).toBeUndefined();
        vi.setSystemTime(disconnectedAt + 5_000);
      }
      await watchdog.tick();
    }
    expect(sockets).toHaveLength(4);
    expect(watchdog.snapshot().lastRebuildAt).toEqual(new Date(13_000));
    expect(notify.mock.calls).toEqual([["unhealthy"]]);
  } finally {
    await watchdog.stop();
  }
});

it("escalates once after three failed replacements and continues retrying with exponential backoff", async () => {
  const { watchdog, sockets, notify } = fixture(new Set([1, 2, 3, 4]));
  try {
    await watchdog.tick();
    for (let i = 0; i < 20; i++) sockets[0].emit("error", new Error("BrokenPipe"));
    await watchdog.tick();
    for (const retryAt of [5_000, 15_000, 35_000, 75_000]) {
      vi.setSystemTime(retryAt - 1);
      expect(watchdog.tick()).toBeUndefined();
      vi.setSystemTime(retryAt);
      await watchdog.tick();
    }
    expect(sockets).toHaveLength(6);
    expect(watchdog.snapshot()).toMatchObject({ connected: true, state: "unhealthy" });
    expect(notify.mock.calls).toEqual([["unhealthy"], ["rebuild_failed"]]);
    vi.setSystemTime(105_000);
    await watchdog.tick();
    expect(notify.mock.calls).toEqual([["unhealthy"], ["rebuild_failed"], ["recovered"]]);
  } finally {
    await watchdog.stop();
  }
});

it("starts a new failure streak after a successful handshake during an outage", async () => {
  const { watchdog, sockets, notify } = fixture(new Set([1, 2, 4, 5, 6]));
  try {
    await watchdog.tick();
    for (let i = 0; i < 20; i++) sockets[0].emit("error", new Error("BrokenPipe"));
    await watchdog.tick();
    vi.setSystemTime(5_000);
    await watchdog.tick();
    vi.setSystemTime(15_000);
    await watchdog.tick();
    expect(sockets).toHaveLength(4);

    sockets[3].emit("disconnected");
    for (const retryAt of [20_000, 25_000]) {
      vi.setSystemTime(retryAt);
      await watchdog.tick();
      expect(notify.mock.calls).toEqual([["unhealthy"]]);
    }
    vi.setSystemTime(35_000);
    await watchdog.tick();
    expect(notify.mock.calls).toEqual([["unhealthy"], ["rebuild_failed"]]);
  } finally {
    await watchdog.stop();
  }
});
