// The run list (execution-state snapshot) is sent again after a failed upload and after
// each registration, with the rules of the CLI daemon (cli/upload-hooks.mjs).
//
// Real modules: the REST client, the daemon client, the connection state, the
// registration handler and, for the reconnect, the SSE listener. Fakes: `fetch` and the
// embedded agent run.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConnectionState } from "../connection-state.js";
import { createConnectionRegisteredHandler } from "../connection-registered.js";
import { createDaemonRestClient } from "../daemon-rest-client.js";
import { OpenClawDaemonClient, type WakeRunContext } from "../daemon-client.js";
import { ChorusSseListener } from "../sse-listener.js";

const RESEND_DELAYS_MS = [1_000, 5_000, 15_000, 30_000, 60_000];
const CONFIRM_DELAY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

type Answer = number | "network" | Promise<number>;

interface Post {
  path: string;
  body: Record<string, unknown>;
}

/** Lets the promise chains run without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function setup() {
  const posts: Post[] = [];
  /** Answers for the next run list uploads, in order. When it is empty the upload succeeds. */
  const listAnswers: Answer[] = [];

  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body as string) : {};
    posts.push({ path, body });
    if (path === "/api/daemon/turn-advance") {
      return new Response(JSON.stringify({ data: { turn: { uuid: "turn-1" } } }), { status: 200 });
    }
    if (path !== "/api/daemon/execution-state") return new Response("{}", { status: 200 });
    const answer = await (listAnswers.shift() ?? 200);
    if (answer === "network") throw new Error("ECONNREFUSED");
    return new Response("{}", { status: answer });
  }) as unknown as typeof fetch;

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const connectionState = new ConnectionState();
  const restClient = createDaemonRestClient({
    url: "https://chorus.example.com",
    apiKey: "cho_test",
    getConnectionUuid: () => connectionState.getConnectionUuid(),
    fetchImpl,
    logger,
  });

  /** The embedded runs that have started and not ended yet, by entity UUID. */
  const runs = new Map<string, { finish: () => void; crash: () => void }>();
  const runContext = {
    agent: {
      runEmbeddedAgent: (params: { sessionId: string }) =>
        new Promise((resolve, reject) => {
          runs.set(params.sessionId, {
            finish: () => resolve({ meta: {} }),
            crash: () => reject(new Error("boom")),
          });
        }),
      session: {
        getSessionEntry: () => undefined,
        resolveSessionFilePath: (sessionId: string) => `/ws/${sessionId}.jsonl`,
      },
    },
    sessionKey: "agent:main:main",
    agentId: "main",
    config: {},
    workspaceDir: "/ws",
    timeoutMs: 60_000,
    modelRef: null,
  } as unknown as WakeRunContext;

  const daemonClient = new OpenClawDaemonClient({
    restClient,
    resolveRunContext: () => runContext,
    redispatch: () => {},
    buildTurnPrompt: () => "",
    logger,
  });
  const onConnectionId = createConnectionRegisteredHandler({ connectionState, daemonClient, logger });

  /** Start a wake for a task and wait until its embedded run is going. */
  async function startRun(entityUuid: string) {
    const done = daemonClient.runWake({ prompt: "p", contextKey: `ctx:${entityUuid}`, entityType: "task", entityUuid });
    await settle();
    return { done, ...runs.get(entityUuid)! };
  }

  /** The run lists sent so far: for each, the connection and the entity UUIDs. */
  const lists = () =>
    posts
      .filter((p) => p.path === "/api/daemon/execution-state")
      .map((p) => ({
        connection: p.body.connectionUuid as string,
        runs: (p.body.executions as Array<{ entityUuid: string }>).map((e) => e.entityUuid),
      }));

  return { posts, lists, listAnswers, connectionState, daemonClient, onConnectionId, startRun, logger, fetchImpl };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a failed run list upload", () => {
  it.each([
    ["a network error", "network"],
    ["a 429", 429],
    ["a 503", 503],
  ] as const)("is followed by the current list after %s, without a run change", async (_name, answer) => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(answer);
    await t.startRun("task-1");
    expect(t.lists()).toEqual([{ connection: "conn-1", runs: ["task-1"] }]);

    await vi.advanceTimersByTimeAsync(RESEND_DELAYS_MS[0] - 1);
    expect(t.lists()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.lists()).toEqual([
      { connection: "conn-1", runs: ["task-1"] },
      { connection: "conn-1", runs: ["task-1"] },
    ]);
  });

  it("is repeated after 1, 5, 15, 30 and 60 seconds, then not again until the next run change", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(503, 503, 503, 503, 503, 503);
    const run = await t.startRun("task-1");

    let sent = 1;
    for (const delay of RESEND_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(t.lists()).toHaveLength(sent);
      await vi.advanceTimersByTimeAsync(1);
      sent += 1;
      expect(t.lists()).toHaveLength(sent);
    }
    expect(sent).toBe(6);

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(t.lists()).toHaveLength(6);
    expect(t.logger.warn).toHaveBeenCalledWith(expect.stringContaining("not sent after 6 attempts"));

    // The next change starts over.
    t.listAnswers.push(503);
    run.finish();
    await run.done;
    await settle();
    expect(t.lists()).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(RESEND_DELAYS_MS[0]);
    expect(t.lists()).toHaveLength(8);
    expect(t.lists().at(-1)).toEqual({ connection: "conn-1", runs: [] });
  });

  it("is not repeated when the server refused it", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(400);
    await t.startRun("task-1");

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(t.lists()).toHaveLength(1);
  });

  it("is followed by one more list a minute after uploads work again, in case the server stores the failed one late", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(503);
    await t.startRun("task-1");
    await vi.advanceTimersByTimeAsync(RESEND_DELAYS_MS[0]);
    expect(t.lists()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(CONFIRM_DELAY_MS - 1);
    expect(t.lists()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.lists()).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(t.lists()).toHaveLength(3);
  });

  it("is repeated with the connection of that moment", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(503);
    await t.startRun("task-1");

    t.connectionState.setConnectionUuid("conn-2");
    await vi.advanceTimersByTimeAsync(RESEND_DELAYS_MS[0]);
    expect(t.lists().at(-1)).toEqual({ connection: "conn-2", runs: ["task-1"] });
  });
});

describe("an older run list", () => {
  it("is never sent again once a run has changed", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(503);
    const run = await t.startRun("task-1");

    // The run ends while the repeat of the list that has it is waiting.
    run.finish();
    await run.done;
    await settle();
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"], []]);

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    // Only the check a minute after the recovery follows, with the list of that moment.
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"], [], []]);
  });

  it("is not repeated when a newer list is already waiting behind it", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    const first = deferred<number>();
    t.listAnswers.push(first.promise);
    const run = await t.startRun("task-1");
    run.finish();
    await run.done;
    await settle();
    // The second list waits for the answer to the first.
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"]]);

    first.resolve(503);
    await settle();
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"], []]);

    await vi.advanceTimersByTimeAsync(CONFIRM_DELAY_MS - 1);
    expect(t.lists()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"], [], []]);
  });
});

describe("a crash report", () => {
  it("goes behind the lists that still have the run, and before the list without it", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    const first = deferred<number>();
    t.listAnswers.push(first.promise);
    const run = await t.startRun("task-1");

    run.crash();
    await run.done;
    await settle();
    const sequence = () =>
      t.posts
        .filter((p) => p.path !== "/api/daemon/turn-advance")
        .map((p) => (p.path === "/api/daemon/report-interrupt"
          ? `report:${p.body.reason}`
          : `list:${(p.body.executions as unknown[]).length}`));
    // The list that has the run is not answered yet: a report now could be overwritten by it.
    expect(sequence()).toEqual(["list:1"]);

    first.resolve(200);
    await settle();
    expect(sequence()).toEqual(["list:1", "report:crash", "list:0"]);
  });
});

describe("a wake", () => {
  it("is not delayed by a run list upload that never gets an answer", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(new Promise<number>(() => {}));

    const first = await t.startRun("task-1");
    first.crash();
    await first.done;
    const second = await t.startRun("task-2");
    second.finish();
    await second.done;

    const turns = t.posts.filter((p) => p.path === "/api/daemon/turn-advance").map((p) => p.body.status);
    expect(turns).toEqual(["running", "interrupted", "running", "ended"]);
    expect(t.lists()).toHaveLength(1);
  });

  it("gets its crash report and the later lists out when an upload never gets an answer", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push(new Promise<number>(() => {}));
    const run = await t.startRun("task-1");
    run.crash();
    await run.done;

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(t.posts.filter((p) => p.path !== "/api/daemon/turn-advance")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.posts.filter((p) => p.path === "/api/daemon/report-interrupt")).toHaveLength(1);
    expect(t.lists().map((l) => l.runs)).toEqual([["task-1"], []]);
    expect(t.logger.warn).toHaveBeenCalledWith(expect.stringContaining("no answer within 10000 ms"));
  });

  it("is not broken by run list uploads that keep failing", async () => {
    const t = setup();
    t.connectionState.setConnectionUuid("conn-1");
    t.listAnswers.push("network", 503, 429, "network", 503, 503, 503, 503);

    const run = await t.startRun("task-1");
    await vi.advanceTimersByTimeAsync(10_000);
    run.finish();
    await run.done;
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    const turns = t.posts.filter((p) => p.path === "/api/daemon/turn-advance").map((p) => p.body.status);
    expect(turns).toEqual(["running", "ended"]);
    expect(t.logger.error).not.toHaveBeenCalled();
  });
});

describe("a registration", () => {
  it("sends the current list when the connection keeps its ID", async () => {
    const t = setup();
    t.onConnectionId("conn-1");
    await settle();
    // The first registration sends an empty list: it ends runs that a crashed process left behind.
    expect(t.lists()).toEqual([{ connection: "conn-1", runs: [] }]);

    await t.startRun("task-1");
    expect(t.lists()).toHaveLength(2);

    // The stream dropped and the server ended the run. The plugin registers again.
    t.onConnectionId("conn-1");
    await settle();
    expect(t.lists()).toHaveLength(3);
    expect(t.lists().at(-1)).toEqual({ connection: "conn-1", runs: ["task-1"] });
  });

  it("sends the current list when the connection gets a new ID", async () => {
    const t = setup();
    t.onConnectionId("conn-1");
    await t.startRun("task-1");

    t.onConnectionId("conn-2");
    await settle();
    expect(t.lists().at(-1)).toEqual({ connection: "conn-2", runs: ["task-1"] });
  });

  it("sends a run that started before the connection had an ID", async () => {
    const t = setup();
    await t.startRun("task-1");
    expect(t.lists()).toEqual([]);

    t.onConnectionId("conn-1");
    await settle();
    expect(t.lists()).toEqual([{ connection: "conn-1", runs: ["task-1"] }]);
  });

  it("sends the list after a reconnect of the event stream", async () => {
    const t = setup();
    const streams = [deferred<void>(), deferred<void>()];
    let opened = 0;
    const encoder = new TextEncoder();
    // The stream of the listener: each one registers, then stays open until the test closes it.
    vi.stubGlobal("fetch", vi.fn(async () => {
      const n = opened++;
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({ type: "connection_registered", connectionUuid: `conn-${n + 1}` })}\n\n`,
          ));
          await streams[n].promise;
          controller.close();
        },
      });
      return { ok: true, status: 200, body } as unknown as Response;
    }));
    const listener = new ChorusSseListener({
      chorusUrl: "https://chorus.example.com",
      apiKey: "cho_test",
      logger: t.logger,
      onEvent: () => {},
      onConnectionId: t.onConnectionId,
      onReconnect: async () => {},
    });

    await listener.connect();
    await settle();
    await t.startRun("task-1");
    expect(t.lists().at(-1)).toEqual({ connection: "conn-1", runs: ["task-1"] });
    const before = t.lists().length;

    streams[0].resolve();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(opened).toBe(2);
    expect(t.lists().slice(before)).toEqual([{ connection: "conn-2", runs: ["task-1"] }]);
    listener.disconnect();
  });
});
