// A message that came while the daemon was away, delivered to the real CLI daemon (router, queue, waker, reporters)
// through the real route handlers and database. Only the model process, the stream and the login are played.
// With CHORUS_TEST_LEGACY_CLI_DIR set to the `cli` folder of a released package, the daemon of that release runs instead.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { ConnectionHandle } from "../daemon-connection.service";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import { buildDaemon as currentDaemon } from "../../../cli/daemon.mjs";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

const releasedCli = process.env.CHORUS_TEST_LEGACY_CLI_DIR;
const BLOCK = "You were offline";

interface Run { sessionId: string; prompt: string; finish: () => void }
interface SpawnParams { sessionId: string; prompt: string; onChild: (child: object) => void }
type Handler = (request: NextRequest, context: { params: Promise<object> }) => Promise<Response>;
type Listener = {
  onConnectionId(uuid: string): void; onControl(event: unknown): void; onEvent(event: unknown): void; onReconnect(): void;
};

describe(`a message that came while the daemon was away, with the ${releasedCli ? "released" : "current"} daemon`, { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>>;
  let folder: string;
  let w: World;
  let agent: AgentAuthContext;
  let ideaUuid: string;
  let connectionUuid: string;
  let closing: boolean;
  let streamDown: boolean;
  let runs: Run[];
  let listener: Listener;
  let handle: ConnectionHandle;
  let buildDaemon: typeof currentDaemon;
  let connections: typeof import("../daemon-connection.service");
  let executions: typeof import("../daemon-execution.service");
  let sessions: typeof import("../daemon-session.service");
  let missed: typeof import("../missed-wake.service");
  let notifications: typeof import("../notification.service");
  let bus: typeof import("@/lib/event-bus");
  let routes: Record<string, Record<string, unknown>>;

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    buildDaemon = releasedCli ? (await import(pathToFileURL(resolve(releasedCli, "daemon.mjs")).href)).buildDaemon : currentDaemon;
    if (releasedCli) expect(buildDaemon).not.toBe(currentDaemon);
    folder = await mkdtemp(join(tmpdir(), "missed-wake-daemon-"));
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    [connections, executions, sessions, missed, notifications, bus] = await Promise.all([
      import("../daemon-connection.service"), import("../daemon-execution.service"), import("../daemon-session.service"),
      import("../missed-wake.service"), import("../notification.service"), import("@/lib/event-bus"),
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
    await db.missedWake.deleteMany({});
    runs = [];
    closing = false;
    streamDown = false;
    w = await createWorld(db);
    agent = await w.newAgent("Riker", ["developer_agent"]);
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: agent.actorUuid, role: "editor" } });
    state.auth = agent;
    ideaUuid = await w.newIdea();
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

  const startDaemon = () => {
    const creds = { url: "http://chorus.test", apiKey: "cho_test", agentUuid: agent.actorUuid };
    const daemon = buildDaemon(creds, {
      cwd: folder, browseRoots: [folder], logger: { info() {}, warn() {}, error() {} }, fetchImpl,
      mcpClient: { callTool },
      lineage: { resolve: async () => ({ rootIdeaUuid: ideaUuid, directIdeaUuid: ideaUuid }) },
      spawner: { wakeErrorSource: "claude", env: {}, wake },
      makeSseListener: (made: object) => made,
    });
    listener = (daemon.connections[0] as unknown as { sseListener: Listener }).sseListener;
    bus.eventBus.on(bus.controlEventName(connectionUuid), (event) => { if (!streamDown) listener.onControl(event); });
    bus.eventBus.on(`notification:agent:${agent.actorUuid}`, stream);
    listener.onConnectionId(connectionUuid);
  };
  /** What the events route sends to a daemon connection for a message with a turn. */
  const stream = (event: Record<string, unknown>) => {
    if (streamDown || typeof event.turnUuid !== "string") return;
    void sessions.getWakeRecoveryDelivery(w.companyUuid, agent.actorUuid, connectionUuid, event.turnUuid).then((recovered) => {
      if (!recovered) return;
      listener.onEvent({
        ...event, wakeRecoveryProtocol: 1, ...recovered, suppressWake: event.suppressWake === true || !recovered.wakeContext,
      });
    });
  };
  const register = async () => {
    const registered = await connections.registerConnection(w.companyUuid, agent.actorUuid, {
      clientType: "claude_code", clientVersion: "1", host: "box", cwd: folder, startedAt: new Date(Date.now() - 3_600_000),
    } as Parameters<typeof connections.registerConnection>[2]);
    if (!registered || connections.isConnectionConflict(registered)) throw new Error("Could not register the connection");
    handle = registered;
  };
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const handler = routes[new URL(input).pathname]?.[method] as Handler | undefined;
    if (!handler) return new Response("{}", { status: 404 });
    return handler(new NextRequest(input, { method, body: init.body as string }), { params: Promise.resolve({}) });
  };
  /** The agent's own messages, as the daemon reads them when its stream is back. */
  const callTool = async (name: string, args: { status?: string } = {}) => {
    if (name !== "chorus_get_notifications") return {};
    const rows = await db.notification.findMany({
      where: { recipientUuid: agent.actorUuid, ...(args.status === "unread" ? { readAt: null } : {}) }, orderBy: { createdAt: "desc" },
    });
    return { notifications: JSON.parse(JSON.stringify(rows)) };
  };
  /** The model process: runs until the test finishes it. */
  const wake = ({ sessionId, prompt, onChild }: SpawnParams) => new Promise((done) => {
    onChild({ pid: 1 });
    if (closing) return done({ sessionId, exitCode: 0, isNew: false });
    runs.push({ sessionId, prompt, finish: () => done({ sessionId, exitCode: 0, isNew: false }) });
  });

  const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 20 });
  /** Long enough for the daemon to have started anything it was going to start. */
  const settle = () => new Promise((done) => setTimeout(done, 400));
  const mention = (message: string) => notifications.createReturningTurn({
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, recipientType: "agent", recipientUuid: agent.actorUuid,
    entityType: "idea", entityUuid: ideaUuid, entityTitle: "Idea", projectName: "project", action: "mentioned", message,
    actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
  });
  /** The daemon's computer is off: the server sees the stream end. */
  const away = async () => {
    await connections.markDisconnected(w.companyUuid, handle);
    await executions.reconcileOffline(w.companyUuid, handle);
  };
  /** The daemon is back with the same connection and reads what it can find by itself. */
  const back = async () => {
    listener.onReconnect();
    await register();
    expect(handle.uuid).toBe(connectionUuid);
    listener.onConnectionId(connectionUuid);
    await settle();
  };
  const kept = () => db.missedWake.findMany({ where: { companyUuid: w.companyUuid }, orderBy: [{ sentAt: "asc" }, { uuid: "asc" }] });
  const turnOf = async (index = 0) => db.daemonSessionTurn.findUniqueOrThrow({ where: { uuid: (await kept())[index].turnUuid! } });

  it("starts one run for a mention when the daemon is back, and the run ends", async () => {
    await away();
    expect((await mention("Look at the export")).turn).toBeNull();
    await back();
    expect(runs).toEqual([]);
    expect(await kept()).toMatchObject([{ state: "waiting" }]);

    await missed.pollMissedWakes();
    await until(() => expect(runs).toHaveLength(1));
    expect(await kept()).toMatchObject([{ state: "sent" }]);
    expect(runs[0].sessionId).toBe(ideaUuid);
    expect(runs[0].prompt).toContain("Idea");
    if (!releasedCli) expect(runs[0].prompt).toContain("Look at the export");
    await until(async () => expect(await turnOf()).toMatchObject({ trigger: "mentioned", status: "running" }));
    runs[0].finish();
    await until(async () => expect(await turnOf()).toMatchObject({ status: "ended" }));

    // The ping and the event were one wake, and the next pass and the next reconnect add none.
    await missed.pollMissedWakes();
    await away();
    await back();
    expect(runs).toHaveLength(1);
  });

  it("starts one run for several mentions of one idea", async () => {
    await away();
    const { notification: earlier } = await mention("First: the export is empty");
    await mention("Second: also check the header");
    await db.missedWake.update({ where: { notificationUuid: earlier.uuid }, data: { sentAt: new Date(Date.now() - 60_000) } });
    await back();
    await missed.pollMissedWakes();
    await until(() => expect(runs).toHaveLength(1));
    const [first, second] = await kept();
    expect([first.state, second.state, first.turnUuid]).toEqual(["sent", "sent", second.turnUuid]);
    if (!releasedCli) {
      expect(runs[0].prompt).toContain(BLOCK);
      const block = runs[0].prompt.slice(runs[0].prompt.indexOf(BLOCK));
      expect(block.indexOf("First: the export is empty")).toBeGreaterThan(0);
      expect(block.indexOf("Second: also check the header")).toBeGreaterThan(block.indexOf("First: the export is empty"));
    }
    runs[0].finish();
    await until(async () => expect(await turnOf()).toMatchObject({ status: "ended" }));
    await settle();
    expect(runs).toHaveLength(1);
  });

  it("fetches the wake when the server stopped right after the commit and published nothing", async () => {
    await away();
    await mention("Look at the export");
    await back();
    streamDown = true;
    await missed.pollMissedWakes();
    await settle();
    expect(runs).toEqual([]);
    expect(await kept()).toMatchObject([{ state: "sent" }]);

    streamDown = false;
    await away();
    await back();
    await until(() => expect(runs).toHaveLength(1));
    runs[0].finish();
    await until(async () => expect(await turnOf()).toMatchObject({ status: "ended" }));
    await settle();
    expect(runs).toHaveLength(1);
  });

  it("starts nothing for a live mention a second time", async () => {
    expect((await mention("Look at the export")).turn).not.toBeNull();
    await until(() => expect(runs).toHaveLength(1));
    expect(await kept()).toEqual([]);
    await missed.pollMissedWakes();
    await settle();
    expect(runs).toHaveLength(1);
  });
});
