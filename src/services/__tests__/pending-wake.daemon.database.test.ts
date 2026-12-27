// Wakes from the Pending list with the real CLI daemon (router, queue, waker, reporters), route handlers and database.
// Only the model process, the stream and the login are played.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { ConnectionHandle } from "../daemon-connection.service";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import { buildDaemon } from "../../../cli/daemon.mjs";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMIT = { kind: "execution", source: "claude", message: "You've hit your limit" };

interface Run { sessionId: string; prompt: string; finish: (limitResetsAt?: Date) => void }
interface SpawnParams { sessionId: string; prompt: string; onChild: (child: object) => void; onMessage: (message: object) => void }
type Handler = (request: NextRequest, context: { params: Promise<object> }) => Promise<Response>;

describe("wakes from the Pending list with the real daemon", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>>;
  let folder: string;
  let w: World;
  let agent: AgentAuthContext;
  let ideaUuid: string;
  let connectionUuid: string;
  let startedAt: Date;
  let closing: boolean;
  let runListFails: boolean;
  let runs: Run[];
  let connection: { sseListener: { onConnectionId(uuid: string): void; onControl(event: unknown): void; onReconnect(): void } };
  let handle: ConnectionHandle;
  let connections: typeof import("../daemon-connection.service");
  let executions: typeof import("../daemon-execution.service");
  let pending: typeof import("../pending-actions.service");
  let wakes: typeof import("../pending-wake.service");
  let notifications: typeof import("../notification.service");
  let bus: typeof import("@/lib/event-bus");
  let routes: Record<string, Record<string, unknown>>;

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    folder = await mkdtemp(join(tmpdir(), "pending-wake-daemon-"));
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    [connections, executions, pending, wakes, notifications, bus] = await Promise.all([
      import("../daemon-connection.service"), import("../daemon-execution.service"), import("../pending-actions.service"),
      import("../pending-wake.service"), import("../notification.service"), import("@/lib/event-bus"),
    ]);
    routes = {
      "/api/daemon/turn-advance": await import("@/app/api/daemon/turn-advance/route"),
      "/api/daemon/execution-state": await import("@/app/api/daemon/execution-state/route"),
      "/api/daemon/report-interrupt": await import("@/app/api/daemon/report-interrupt/route"),
      "/api/daemon/pending-turns": await import("@/app/api/daemon/pending-turns/route"),
      "/api/daemon/transcript": await import("@/app/api/daemon/transcript/route"),
    };
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await backend?.stop();
    await rm(folder, { recursive: true, force: true });
  }, 60_000);

  beforeEach(async () => {
    await db.pendingStopDecision.deleteMany({});
    runs = [];
    closing = false;
    runListFails = false;
    w = await createWorld(db);
    agent = await w.newAgent("Riker", ["developer_agent"]);
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: agent.actorUuid, role: "editor" } });
    state.auth = agent;
    ideaUuid = await w.newIdea();
    startedAt = new Date(Date.now() - HOUR);
    await register();
    connectionUuid = handle.uuid;
    startDaemon();
  });
  // Lets the daemon empty its queue, so nothing of it reaches the next test.
  afterEach(async () => {
    bus.eventBus.removeAllListeners();
    closing = true;
    for (const run of runs) run.finish();
    await settle();
  });

  const startDaemon = (maxConcurrency?: number) => {
    bus.eventBus.removeAllListeners(bus.controlEventName(connectionUuid));
    const creds = { url: "http://chorus.test", apiKey: "cho_test", agentUuid: agent.actorUuid };
    const daemon = buildDaemon(creds, {
      maxConcurrency,
      cwd: folder, browseRoots: [folder], logger: { info() {}, warn() {}, error() {} }, fetchImpl,
      mcpClient: { callTool: async () => ({ notifications: [] }) },
      lineage: { resolve: async () => ({ rootIdeaUuid: ideaUuid, directIdeaUuid: ideaUuid }) },
      spawner: { wakeErrorSource: "claude", env: {}, wake },
      makeSseListener: (listener: object) => listener,
    });
    connection = daemon.connections[0] as unknown as typeof connection;
    bus.eventBus.on(bus.controlEventName(connectionUuid), (event) => connection.sseListener.onControl(event));
    connection.sseListener.onConnectionId(connectionUuid);
  };
  const register = async () => {
    const registered = await connections.registerConnection(w.companyUuid, agent.actorUuid, {
      clientType: "claude_code", clientVersion: "1", host: "box", cwd: folder, startedAt,
    } as Parameters<typeof connections.registerConnection>[2]);
    if (!registered || connections.isConnectionConflict(registered)) throw new Error("Could not register the connection");
    handle = registered;
  };
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (runListFails && input.endsWith("/execution-state")) return new Response("{}", { status: 503 });
    const handler = routes[new URL(input).pathname]?.[method] as Handler | undefined;
    if (!handler) return new Response("{}", { status: 404 });
    return handler(new NextRequest(input, { method, body: init.body as string }), { params: Promise.resolve({}) });
  };
  /** The model process: runs until the test finishes it, by itself or at the plan limit. */
  const wake = ({ sessionId, prompt, onChild, onMessage }: SpawnParams) => new Promise((resolve) => {
    onChild({ pid: 1 });
    if (closing) return resolve({ sessionId, exitCode: 0, isNew: false });
    runs.push({ sessionId, prompt, finish: (limitResetsAt) => {
      if (limitResetsAt) onMessage({ type: "rate_limit_event", rate_limit_info: { status: "rejected", unifiedWindows: {
        five_hour: { utilization: 1, resetsAt: limitResetsAt.getTime() / 1000, status: "rejected" },
      } } });
      resolve({ sessionId, exitCode: limitResetsAt ? 1 : 0, isNew: false, ...(limitResetsAt ? { wakeError: LIMIT } : {}) });
    } });
  });

  const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 20 });
  /** Long enough for the daemon to have started anything it was going to start. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
  const newTask = async () => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "in_progress", createdByUuid: w.person.actorUuid,
  } })).uuid;
  const newSession = async (sessionId: string, runtimeCwd: string | null = null) => (await db.daemonSession.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId, directIdeaUuid: ideaUuid, originConnectionUuid: connectionUuid, runtimeCwd,
  } })).uuid;
  const failedTurn = async (sessionUuid: string) => {
    const at = new Date(Date.now() - HOUR);
    const { uuid } = await db.daemonSessionTurn.create({ data: {
      sessionUuid, seq: 1, trigger: "mentioned", status: "interrupted", interruptedReason: "crash", wakeError: LIMIT,
      createdAt: at, startedAt: at, endedAt: at,
    } });
    return { key: `exec_failed_turn:${uuid}`, sessionUuid };
  };
  /** A failed run of a task, in the task's own conversation. */
  const failedTask = async (runtimeCwd?: string) => {
    const taskUuid = await newTask();
    return { ...await failedTurn(await newSession(`task:${taskUuid}`, runtimeCwd)), conversation: `task:${taskUuid}` };
  };
  /** A message about the idea, as when somebody mentions the agent. */
  const mention = () => notifications.createReturningTurn({
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, recipientType: "agent", recipientUuid: agent.actorUuid,
    entityType: "idea", entityUuid: ideaUuid, entityTitle: "Idea", projectName: "project", action: "mentioned", message: "Look",
    actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
  });
  const list = () => pending.buildPendingItems(w.person);
  const item = async (key: string) => (await list()).find((entry) => entry.key === key);
  const click = async (key: string) => {
    const shown = await item(key);
    expect(await wakes.requestStopWake(w.person, key, shown!.version)).toMatchObject({ ok: true, wake: { state: "sent" } });
  };
  const poll = async (inMinutes = 0) => {
    const at = new Date(Date.now() + inMinutes * MINUTE);
    await db.daemonConnection.update({ where: { uuid: connectionUuid }, data: { lastSeenAt: at } });
    await wakes.pollStopWakes(at);
  };
  const stateOf = async (key: string) => (await db.pendingStopDecision.findFirstOrThrow({ where: { itemKey: key } })).wakeState;
  const lastTurn = (sessionUuid: string) => db.daemonSessionTurn.findFirstOrThrow({ where: { sessionUuid }, orderBy: { seq: "desc" } });
  /** The stream drops and returns; the daemon process, and so its queue, stays. */
  const reconnect = async () => {
    await connections.markDisconnected(w.companyUuid, handle);
    await executions.reconcileOffline(w.companyUuid, connectionUuid);
    connection.sseListener.onReconnect();
    await register();
    expect(handle.uuid).toBe(connectionUuid);
    connection.sseListener.onConnectionId(connectionUuid);
  };

  it("runs two failed task wakes and a normal wake of a busy idea, each in its own conversation", async () => {
    await mention();
    await until(() => expect(runs).toHaveLength(1));
    const tasks = [await failedTask(), await failedTask()];
    for (const { key } of tasks) await click(key);
    const { turn } = await mention();
    await settle();
    expect(await list()).toEqual([]);

    for (let i = 0; i < 4; i += 1) {
      await until(() => expect(runs.length).toBeGreaterThan(i));
      runs[i].finish();
    }
    await until(async () => expect((await db.daemonSessionTurn.findUniqueOrThrow({ where: { uuid: turn!.uuid } })).status).toBe("ended"));
    await settle();
    expect(runs.map((run) => run.sessionId).sort()).toEqual([ideaUuid, ideaUuid, ...tasks.map((task) => task.conversation)].sort());
    for (const { key, sessionUuid } of tasks) {
      expect(await lastTurn(sessionUuid)).toMatchObject({ trigger: "resume", status: "ended" });
      await poll();
      expect(await stateOf(key)).toBe("started");
    }
    expect(await list()).toEqual([]);
  });

  it("brings a woken run that hits the limit again back with its error and the new reset", async () => {
    const { key, sessionUuid } = await failedTask();
    await click(key);
    await until(() => expect(runs).toHaveLength(1));
    const resetsAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 2 * HOUR);
    runs[0].finish(resetsAt);
    await until(async () => expect(await list()).toHaveLength(1));
    await until(async () => expect((await list())[0].wake).toMatchObject({ state: null, limitResetsAt: resetsAt.toISOString() }));
    expect(await list()).toMatchObject([{
      type: "exec_interrupted", reasonParams: { errorText: LIMIT.message }, actions: expect.arrayContaining(["wake"]),
    }]);
    expect(await lastTurn(sessionUuid)).toMatchObject({ trigger: "resume", status: "interrupted", wakeError: LIMIT });
  });

  it("brings a woken run whose folder is missing back with that error", async () => {
    const { key, sessionUuid } = await failedTask(join(folder, "removed"));
    await click(key);
    await until(async () => expect(await list()).toHaveLength(1));
    const turn = await lastTurn(sessionUuid);
    expect(turn).toMatchObject({ trigger: "resume", status: "interrupted", interruptedReason: "invalid_path" });
    expect(await list()).toMatchObject([{ key: `exec_failed_turn:${turn.uuid}`, reasonParams: { errorText: (turn.wakeError as { message: string }).message } }]);
    expect(runs).toEqual([]);
  });

  describe("queued behind other work when the stream reconnects", () => {
    /** Without its run list, the daemon looks like one of an older version. */
    const queued = async (sendsRunList: boolean) => {
      startDaemon(1);
      await mention();
      await until(() => expect(runs).toHaveLength(1));
      const stop = await failedTask();
      await click(stop.key);
      await until(async () => expect(await db.daemonExecution.count({ where: { connectionUuid, status: "queued" } })).toBe(1));
      runListFails = !sendsRunList;
      await reconnect();
      return stop;
    };

    it("stays out of the list for as long as the daemon has it in its queue", async () => {
      const stop = await queued(true);
      await until(async () => expect(await db.daemonExecution.count({ where: { connectionUuid, status: "queued" } })).toBe(1));
      await poll(61);
      expect(await stateOf(stop.key)).toBe("sent");
      expect(await list()).toEqual([]);
      runs[0].finish();
      await until(() => expect(runs).toHaveLength(2));
      await until(async () => {
        await poll();
        expect(await stateOf(stop.key)).toBe("started");
      });
    });

    it("starts later with its own turn, also when it was already given back", async () => {
      const stop = await queued(false);
      await poll(6);
      expect(await stateOf(stop.key)).toBe("sent");
      await poll(61);
      expect(await item(stop.key)).toMatchObject({ wake: { state: "failed", error: "pending.wakeError.notStartedHour" } });
      runListFails = false;
      runs[0].finish();
      await until(() => expect(runs).toHaveLength(2));
      expect(runs[1].sessionId).toBe(stop.conversation);
      await until(async () => expect(await lastTurn(stop.sessionUuid)).toMatchObject({ trigger: "resume", status: "running" }));
      expect(await list()).toEqual([]);
      expect(await stateOf(stop.key)).toBe("started");
      runs[1].finish();
      await until(async () => expect(await lastTurn(stop.sessionUuid)).toMatchObject({ status: "ended" }));
    });

    it("takes a second click into the same run while both wait in the daemon's queue", async () => {
      const stop = await queued(false);
      await poll(61);
      await click(stop.key);
      await settle();
      runListFails = false;
      runs[0].finish();
      await until(() => expect(runs).toHaveLength(2));
      runs[1].finish();
      await settle();
      expect(runs).toHaveLength(2);
      const turns = await db.daemonSessionTurn.findMany({ where: { sessionUuid: stop.sessionUuid, trigger: "resume" }, orderBy: { seq: "asc" } });
      expect(turns.map((turn) => turn.status)).toEqual(["interrupted", "ended"]);
    });
  });

  it("waits while the conversation is open in a terminal", async () => {
    const { key, sessionUuid } = await failedTask();
    await db.daemonSession.update({ where: { uuid: sessionUuid }, data: { cliLeaseHolder: randomUUID(), cliLeaseExpiresAt: new Date(Date.now() + HOUR) } });
    expect(await wakes.requestStopWake(w.person, key, (await item(key))!.version)).toMatchObject({ wake: { state: "waiting" } });
    await settle();
    expect(runs).toEqual([]);
    await db.daemonSession.update({ where: { uuid: sessionUuid }, data: { cliLeaseHolder: null, cliLeaseExpiresAt: null } });
    await poll();
    await until(() => expect(runs).toHaveLength(1));
  });
});
