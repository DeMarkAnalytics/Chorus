import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { SlackProvider } from "../providers/slack/adapter";
import { OUTAGE_NOTICE_MS } from "../settings";
import { SocketWatchdog, type Outage } from "../watchdog";

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/logger", () => ({ default: { child: () => log } }));

class TestSocket extends EventEmitter {
  constructor(private readonly fail: boolean) { super(); }

  start = vi.fn(async () => {
    if (this.fail) throw new Error("Handshake failed");
    this.emit("connected");
  });
  disconnect = vi.fn(async () => { this.emit("disconnected"); });
}

function fixture(failedClients = new Set<number>(), { outage, startAt = 0 }: { outage?: Outage; startAt?: number } = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startAt);
  log.info.mockClear();
  log.warn.mockClear();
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
  const watchdog = new SocketWatchdog(provider, setConnected, notify, outage);
  /** Ticks every second until this time, like the loop that owns the connection. */
  const runUntil = async (time: number) => {
    while (Date.now() < time) {
      vi.setSystemTime(Math.min(time, Date.now() + 1_000));
      await watchdog.tick();
    }
  };
  const sent = () => notify.mock.calls.map(([notice]) => notice);
  return { provider, sockets, notify, setConnected, watchdog, runUntil, sent };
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
    expect(notify).not.toHaveBeenCalled();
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
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await watchdog.stop();
  }
});

it("retries with exponential backoff, and reports three failed replacements only after the outage itself", async () => {
  const { watchdog, sockets, notify, sent } = fixture(new Set([1, 2, 3, 4, 5, 6, 7]));
  try {
    await watchdog.tick();
    for (let i = 0; i < 20; i++) sockets[0].emit("error", new Error("BrokenPipe"));
    await watchdog.tick();
    for (const retryAt of [5_000, 15_000, 35_000, 75_000, 135_000, 195_000]) {
      vi.setSystemTime(retryAt - 1);
      expect(watchdog.tick()).toBeUndefined();
      vi.setSystemTime(retryAt);
      await watchdog.tick();
    }
    expect(sockets).toHaveLength(8);
    expect(notify).not.toHaveBeenCalled();
    sockets[0].emit("disconnected");
    vi.setSystemTime(OUTAGE_NOTICE_MS - 1);
    await watchdog.tick();
    expect(sockets).toHaveLength(9);
    expect(sent()).toEqual([]);
  } finally {
    await watchdog.stop();
  }
});

/** Every connection attempt from `first` to `last` fails. */
const failing = (first: number, last: number) => new Set(Array.from({ length: last - first + 1 }, (_, index) => first + index));

it("reports an outage once after five minutes, then its failed rebuilds, and once when it ends", async () => {
  const { watchdog, sockets, runUntil, sent } = fixture(failing(1, 8));
  try {
    await watchdog.tick();
    await runUntil(100_000);
    sockets[0].emit("disconnected");
    expect(watchdog.snapshot()).toMatchObject({ state: "unhealthy", connected: false, outage: { since: new Date(100_000), reported: false } });
    await runUntil(100_000 + OUTAGE_NOTICE_MS - 1);
    expect(sent()).toEqual([]);
    await runUntil(100_000 + OUTAGE_NOTICE_MS);
    expect(sent()).toEqual(["unhealthy", "rebuild_failed"]);
    expect(watchdog.snapshot().outage).toEqual({ since: new Date(100_000), reported: true });
    await runUntil(1_000_000);
    expect(sent()).toEqual(["unhealthy", "rebuild_failed", "recovered"]);
    expect(watchdog.snapshot()).toMatchObject({ state: "healthy", outage: undefined });
  } finally {
    await watchdog.stop();
  }
});

it("sends no notice for a connection that is back within five minutes, and logs how long it was down", async () => {
  const { watchdog, sockets, runUntil, sent } = fixture(failing(1, 3));
  try {
    await watchdog.tick();
    await runUntil(100_000);
    sockets[0].emit("disconnected");
    await runUntil(1_000_000);
    expect(watchdog.snapshot().state).toBe("healthy");
    expect(sent()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith({ provider: "slack" }, "Connection is down");
    expect(log.info.mock.calls).toEqual([
      [{ provider: "slack", downMs: 40_000 }, "Connection is back"],
      [{ provider: "slack", outageMs: 40_000, reported: false }, "Connection recovered"],
    ]);
  } finally {
    await watchdog.stop();
  }
});

it("waits for a connection that came back just before the five minutes, and reports it when it drops again", async () => {
  for (const dropsAgain of [false, true]) {
    const { watchdog, sockets, runUntil, sent } = fixture();
    try {
      await watchdog.tick();
      await runUntil(100_000);
      sockets[0].emit("disconnected");
      // Short sessions until the last one starts 10 seconds before the notice is due.
      while (Date.now() < 100_000 + OUTAGE_NOTICE_MS - 10_000) {
        await runUntil(Date.now() + 10_000);
        sockets.at(-1)!.emit("disconnected");
      }
      await runUntil(100_000 + OUTAGE_NOTICE_MS);
      expect(watchdog.snapshot()).toMatchObject({ connected: true, state: "unhealthy" });
      expect(sent()).toEqual([]);
      if (dropsAgain) sockets.at(-1)!.emit("disconnected");
      await runUntil(1_000_000);
      expect(sent()).toEqual(dropsAgain ? ["unhealthy", "recovered"] : []);
    } finally {
      await watchdog.stop();
    }
  }
});

it("starts a new outage when a connection that lasted long enough drops before the next tick", async () => {
  const { watchdog, sockets, runUntil, sent } = fixture(failing(2, 9), { outage: { since: new Date(0), reported: true }, startAt: 1_000_000 });
  try {
    await watchdog.tick();
    sockets[0].emit("disconnected");
    await runUntil(1_005_000);
    vi.setSystemTime(1_040_000);
    sockets[1].emit("disconnected");
    expect(sent()).toEqual(["recovered"]);
    expect(watchdog.snapshot()).toMatchObject({ state: "unhealthy", outage: { since: new Date(1_040_000), reported: false } });
    await runUntil(1_040_000 + OUTAGE_NOTICE_MS - 1);
    expect(sent()).toEqual(["recovered"]);
  } finally {
    await watchdog.stop();
  }
});

it("counts failed rebuilds from the last connection", async () => {
  const { watchdog, sockets, runUntil, sent } = fixture(new Set([1, 2, 4, 5, 6]), { outage: { since: new Date(0), reported: true }, startAt: 1_000_000 });
  try {
    await watchdog.tick();
    sockets[0].emit("disconnected");
    await runUntil(1_020_000);
    expect(sockets).toHaveLength(4);
    sockets[3].emit("disconnected");
    await runUntil(1_030_000);
    expect(sockets).toHaveLength(6);
    expect(sent()).toEqual([]);
    await runUntil(1_040_000);
    expect(sent()).toEqual(["rebuild_failed"]);
  } finally {
    await watchdog.stop();
  }
});

it("reports a new streak of failed rebuilds at once when the outage was already reported", async () => {
  const { watchdog, sockets, runUntil, sent } = fixture(failing(1, 4), { outage: { since: new Date(0), reported: true }, startAt: 1_000_000 });
  try {
    await watchdog.tick();
    expect(sockets).toHaveLength(1);
    sockets[0].emit("disconnected");
    await runUntil(1_000_000 + 5_000 + 5_000);
    expect(sent()).toEqual([]);
    await runUntil(1_000_000 + 5_000 + 5_000 + 10_000);
    expect(sent()).toEqual(["rebuild_failed"]);
  } finally {
    await watchdog.stop();
  }
});

it.each([
  ["continues the five minutes of an outage", 200_000, false, ["unhealthy", "recovered"]],
  ["reports the end of an outage that was already reported", 500_000, true, ["recovered"]],
] as const)("after a takeover %s", async (_, startAt, reported, notices) => {
  const { watchdog, runUntil, sent } = fixture(failing(0, 4), { outage: { since: new Date(0), reported }, startAt });
  try {
    await runUntil(OUTAGE_NOTICE_MS - 1);
    expect(sent()).toEqual([]);
    await runUntil(2_000_000);
    expect(sent().filter(notice => notice !== "rebuild_failed")).toEqual(notices);
  } finally {
    await watchdog.stop();
  }
});

it("starts the five minutes at the first failure when the first connection never works", async () => {
  const { watchdog, runUntil, sent } = fixture(failing(0, 100));
  try {
    await watchdog.tick();
    await runUntil(OUTAGE_NOTICE_MS - 1);
    expect(sent()).toEqual([]);
    await runUntil(OUTAGE_NOTICE_MS);
    expect(sent()).toEqual(["unhealthy", "rebuild_failed"]);
  } finally {
    await watchdog.stop();
  }
});
