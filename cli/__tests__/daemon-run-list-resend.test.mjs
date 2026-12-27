// The assembled daemon keeps the server's run list right after a failed upload and a reconnect.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDaemon } from "../daemon.mjs";

const silent = { info() {}, warn() {}, error() {} };
const RETRY_WINDOW_MS = 10 * 60_000;
let home;
let stopDaemon;

/** A daemon with one connection per folder, and a server that keeps the last list of each connection. */
function fixture(folders = ["a"]) {
  const lists = new Map();
  const uploads = [];
  const requests = [];
  const warnings = [];
  const server = { uploadStatus: () => 200, uploadAnswer: null, commentAnswer: null };
  const fetchImpl = vi.fn(async (url, options = {}) => {
    if (String(url).includes("/report-interrupt")) requests.push("crash report");
    if (!String(url).includes("/execution-state")) {
      return new Response(JSON.stringify({ success: true, data: { turns: [] } }));
    }
    const { connectionUuid, executions } = JSON.parse(options.body);
    const status = server.uploadStatus(connectionUuid);
    uploads.push(connectionUuid);
    requests.push(`list of ${executions.length}`);
    await server.uploadAnswer;
    if (status === 200) lists.set(connectionUuid, executions.map((e) => `${e.entityUuid}:${e.status}`));
    return new Response("{}", { status });
  });

  const finish = new Map();
  const spawner = {
    wake: vi.fn(({ prompt }) => new Promise((resolve) => {
      const name = /task-\w+/.exec(prompt)[0];
      finish.set(name, (result) => resolve({ sessionId: "s", exitCode: 0, ...result }));
    })),
  };
  const listeners = [];
  const daemon = buildDaemon({ url: "https://isolated.invalid", apiKey: "synthetic" }, {
    cwds: folders.map((folder) => join(home, folder)),
    logger: { ...silent, warn: (message) => warnings.push(message) }, fetchImpl, spawner, killer: vi.fn(async () => {}),
    mcpClient: { callTool: vi.fn(async () => server.commentAnswer), async disconnect() {} },
    lineage: { resolve: async () => null },
    makeSseListener: (options) => { listeners.push(options); return { disconnect() {} }; },
  });
  for (const connection of daemon.connections) {
    for (const waker of connection.runtimeWakers.values()) {
      waker.isNewSessionFn = () => true;
      waker.writeMcpConfigFn = () => ({ path: "/synthetic/mcp.json", cleanup() {} });
    }
  }
  stopDaemon = () => { for (const c of daemon.connections) { c.recovery.stop(); c.queue.stop(); } };

  return {
    daemon, listeners, lists, uploads, requests, warnings, server, spawner,
    /** Starts a run that goes on until `finish`. */
    start(index, name) {
      const notification = {
        uuid: `n-${name}`, action: "task_assigned", entityType: "task", entityUuid: name, entityTitle: name,
        projectUuid: "p", message: "", actorType: "user", actorUuid: "u", actorName: "Tester",
      };
      const key = `entity:task:${name}`;
      return daemon.connections[index].waker.wake(notification, key, { key, rootIdeaUuid: null, directIdeaUuid: null });
    },
    finish: (name, result) => finish.get(name)(result),
    /** The server ends the active runs of a connection when its stream drops. */
    drop: (connectionUuid) => lists.set(connectionUuid, []),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  home = mkdtempSync(join(tmpdir(), "chorus-run-list-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
});

afterEach(() => {
  stopDaemon?.();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const settle = () => vi.advanceTimersByTimeAsync(50);

describe("run list after a reconnect", () => {
  it.each([["the same ID", "conn-1"], ["a new ID", "conn-2"]])("shows a run that is still going as running again (%s)", async (_name, nextId) => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    void setup.start(0, "task-one");
    await settle();
    expect(setup.lists.get("conn-1")).toEqual(["task-one:running"]);

    setup.drop("conn-1");
    setup.listeners[0].onReconnect();
    setup.listeners[0].onConnectionId(nextId);
    await settle();
    expect(setup.lists.get(nextId)).toEqual(["task-one:running"]);
  });

  it("sends a run that started before the connection had an ID", async () => {
    const setup = fixture();
    void setup.start(0, "task-one");
    await settle();
    expect(setup.uploads).toEqual([]);

    setup.listeners[0].onConnectionId("conn-1");
    await settle();
    expect(setup.lists.get("conn-1")).toEqual(["task-one:running"]);
  });

  it("leaves out a crashed run that is reported but not cleaned up yet", async () => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    const wake = setup.start(0, "task-one");
    await settle();
    setup.requests.length = 0;
    let posted;
    setup.server.commentAnswer = new Promise((resolve) => { posted = resolve; });
    setup.finish("task-one", { exitCode: 1, backgroundTasksTerminated: true });
    await settle();

    setup.listeners[0].onConnectionId("conn-1");
    await settle();
    expect(setup.requests).toEqual(["crash report", "list of 0"]);
    posted();
    await wake;
  });

  it("sends a crash report behind the lists that still have the run, without holding up the wake", async () => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    const wake = setup.start(0, "task-one");
    await settle();
    setup.requests.length = 0;
    let answer;
    setup.server.uploadAnswer = new Promise((resolve) => { answer = resolve; });
    setup.listeners[0].onConnectionId("conn-1");
    setup.listeners[0].onConnectionId("conn-1");
    await settle();

    setup.finish("task-one", { exitCode: 1 });
    await wake;
    expect(setup.requests).toEqual(["list of 1"]);
    answer();
    await settle();
    expect(setup.requests).toEqual(["list of 1", "list of 1", "crash report", "list of 0"]);
  });

  it("lets a waiting crash report out before the daemon stops", async () => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    const wake = setup.start(0, "task-one");
    await settle();
    let answer;
    setup.server.uploadAnswer = new Promise((resolve) => { answer = resolve; });
    setup.listeners[0].onConnectionId("conn-1");
    await settle();
    setup.finish("task-one", { exitCode: 1 });
    await wake;

    const stopped = setup.daemon.stop();
    await settle();
    expect(setup.requests).not.toContain("crash report");
    answer();
    await stopped;
    expect(setup.requests).toContain("crash report");
  });

  it("stops within 5 seconds and says so when an upload hangs", async () => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    const wake = setup.start(0, "task-one");
    await settle();
    setup.server.uploadAnswer = new Promise(() => {});
    setup.listeners[0].onConnectionId("conn-1");
    await settle();
    setup.finish("task-one", { exitCode: 1 });
    await wake;

    const stopped = setup.daemon.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
    expect(setup.warnings.join()).toMatch(/interrupt report behind them is lost/);
  });

  it("sends nothing for a path that another daemon has taken over", async () => {
    const setup = fixture();
    setup.listeners[0].onConnectionId("conn-1");
    void setup.start(0, "task-one");
    await settle();
    setup.server.uploadStatus = () => 503;
    setup.listeners[0].onConnectionId("conn-1");
    await settle();
    const before = setup.uploads.length;

    setup.listeners[0].onConflict({ host: "h", cwd: "c" });
    setup.finish("task-one");
    await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    expect(setup.uploads).toHaveLength(before);
  });
});

describe("failing uploads", () => {
  it("never delay or break a wake", async () => {
    const setup = fixture();
    setup.server.uploadStatus = () => 503;
    setup.listeners[0].onConnectionId("conn-1");
    const wake = setup.start(0, "task-one");
    await vi.advanceTimersByTimeAsync(0);
    expect(setup.spawner.wake).toHaveBeenCalledTimes(1);
    setup.finish("task-one");
    await wake;

    setup.server.uploadStatus = () => 200;
    await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    expect(setup.lists.get("conn-1")).toEqual([]);
  });

  it("repeat only the list of their own connection", async () => {
    const setup = fixture(["a", "b"]);
    setup.listeners[0].onConnectionId("conn-a");
    setup.listeners[1].onConnectionId("conn-b");
    await settle();
    setup.server.uploadStatus = (id) => (id === "conn-a" ? 503 : 200);
    void setup.start(0, "task-one");
    void setup.start(1, "task-two");
    await settle();
    const sentByB = setup.uploads.filter((id) => id === "conn-b").length;

    setup.server.uploadStatus = () => 200;
    await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    expect(setup.lists).toEqual(new Map([["conn-a", ["task-one:running"]], ["conn-b", ["task-two:running"]]]));
    expect(setup.uploads.filter((id) => id === "conn-b")).toHaveLength(sentByB);
  });
});
