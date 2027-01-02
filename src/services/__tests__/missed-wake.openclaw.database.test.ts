// A message that came while the agent was offline, delivered to the OpenClaw plugin as it is released: its real router,
// control handler, daemon client, REST client and lineage resolver, wired as in its index.ts, against the real route
// handlers and database. Only the agent's run, the stream and the login are played.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { ConnectionHandle } from "../daemon-connection.service";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

// The plugin is a package of its own, outside this project's type check: loaded by path, with the shapes used here.
const plugin = (file: string) => import(/* @vite-ignore */ pathToFileURL(resolve("packages/openclaw-plugin/src", file)).href);
interface PendingTurn { sessionId: string; promptText: string | null }
interface WakeRequest { prompt: string; contextKey: string; entityType?: string; entityUuid?: string; directIdeaUuid?: string | null; rootIdeaUuid?: string | null }
interface DaemonClient { runWake(request: WakeRequest): Promise<void>; onReconnect(): Promise<void>; controlHooks: object }
type Handler = (request: NextRequest, context: { params: Promise<object> }) => Promise<Response>;
type About = { type: "idea" | "task"; uuid: string };

/** The prompt of index.ts for a turn that comes without a message. */
const GENERAL = "A human sent you a new instruction in this conversation";
const OWN = "@mentioned";

describe("a message that came while the agent was offline, with the OpenClaw plugin", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>>;
  let w: World;
  let agent: AgentAuthContext;
  let ideaUuid: string;
  let handle: ConnectionHandle;
  let prompts: string[];
  let streamUp: boolean;
  let router: { dispatch(event: object): void };
  let onControl: (event: object) => void;
  let daemonClient: DaemonClient;
  let parts: Record<string, Record<string, unknown>>;
  let connections: typeof import("../daemon-connection.service");
  let executions: typeof import("../daemon-execution.service");
  let missed: typeof import("../missed-wake.service");
  let notifications: typeof import("../notification.service");
  let bus: typeof import("@/lib/event-bus");
  let routes: Record<string, Record<string, unknown>>;
  let lineageRoute: typeof import("../../app/api/entities/[type]/[uuid]/root-idea/route");

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    const files = ["connection-state.ts", "daemon-rest-client.ts", "lineage.ts", "daemon-client.ts", "control-handler.ts", "event-router.ts"];
    parts = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await plugin(file)])));
    [connections, executions, missed, notifications, bus] = await Promise.all([
      import("../daemon-connection.service"), import("../daemon-execution.service"),
      import("../missed-wake.service"), import("../notification.service"), import("@/lib/event-bus"),
    ]);
    routes = {
      "/api/daemon/turn-advance": await import("@/app/api/daemon/turn-advance/route"),
      "/api/daemon/execution-state": await import("@/app/api/daemon/execution-state/route"),
      "/api/daemon/report-interrupt": await import("@/app/api/daemon/report-interrupt/route"),
      "/api/daemon/pending-turns": await import("@/app/api/daemon/pending-turns/route"),
      "/api/daemon/transcript": await import("@/app/api/daemon/transcript/route"),
    };
    lineageRoute = await import("../../app/api/entities/[type]/[uuid]/root-idea/route");
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await backend?.stop();
  }, 60_000);

  beforeEach(async () => {
    await db.missedWake.deleteMany({});
    prompts = [];
    streamUp = true;
    w = await createWorld(db);
    agent = await w.newAgent("Riker", ["developer_agent"]);
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: agent.actorUuid, role: "editor" } });
    state.auth = agent;
    ideaUuid = await w.newIdea();
    await register();
    startPlugin();
  });
  afterEach(async () => {
    bus.eventBus.removeAllListeners();
    await settle();
  });

  const register = async () => {
    const registered = await connections.registerConnection(w.companyUuid, agent.actorUuid, {
      clientType: "openclaw", clientVersion: "1", host: "box", cwd: "/claw", startedAt: new Date(Date.now() - 3_600_000),
    } as Parameters<typeof connections.registerConnection>[2]);
    if (!registered || connections.isConnectionConflict(registered)) throw new Error("Could not register the connection");
    handle = registered;
  };
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const address = new URL(input);
    const request = new NextRequest(input, { method, body: init.body as string });
    const lineage = address.pathname.match(/^\/api\/entities\/(idea|task)\/([^/]+)\/root-idea$/);
    if (lineage) return lineageRoute.GET(request, { params: Promise.resolve({ type: lineage[1], uuid: lineage[2] }) });
    const handler = routes[address.pathname]?.[method] as Handler | undefined;
    return handler ? handler(request, { params: Promise.resolve({}) }) : new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  /** The MCP tool that the plugin looks a message up with: `chorus_get_notifications`, which calls `list`. */
  const callTool = async (name: string, args: { status?: "unread" | "read" | "all"; limit?: number } = {}) => {
    if (name !== "chorus_get_notifications") return {};
    const { notifications: found } = await notifications.list({
      auth: agent, companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: agent.actorUuid,
      readFilter: args.status ?? "unread", skip: 0, take: args.limit ?? 20,
    });
    return { notifications: JSON.parse(JSON.stringify(found)) };
  };

  /** The wiring of the plugin's index.ts. */
  const startPlugin = () => {
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const creds = { url: "http://chorus.test", apiKey: "cho_test" };
    const connectionState = new (parts["connection-state.ts"].ConnectionState as new () => { getConnectionUuid(): string | null; setConnectionUuid(uuid: string): void })();
    connectionState.setConnectionUuid(handle.uuid);
    const restClient = (parts["daemon-rest-client.ts"].createDaemonRestClient as (options: object) => object)({
      ...creds, getConnectionUuid: () => connectionState.getConnectionUuid(), logger, fetchImpl,
    });
    const lineage = new (parts["lineage.ts"].LineageResolver as new (options: object) => {
      resolve(entity: object): Promise<{ rootIdeaUuid: string | null; directIdeaUuid: string | null }>;
    })({ ...creds, logger, fetchImpl });
    const agentRun = {
      runEmbeddedAgent: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { meta: {} }; },
      resolveAgentDir: () => "/ws/agent", resolveAgentWorkspaceDir: () => "/ws", resolveAgentTimeoutMs: () => 120_000,
      session: { getSessionEntry: () => ({ sessionId: "sid", sessionFile: "f.jsonl" }), resolveSessionFilePath: () => "/ws/sessions/f.jsonl" },
    };
    const redispatch = (request: WakeRequest) => {
      void (async () => {
        let enriched = request;
        if (request.directIdeaUuid == null && request.entityType && request.entityUuid) {
          enriched = { ...request, ...await lineage.resolve({ entityType: request.entityType, entityUuid: request.entityUuid }) };
        }
        await daemonClient.runWake(enriched);
      })();
    };
    daemonClient = new (parts["daemon-client.ts"].OpenClawDaemonClient as new (options: object) => DaemonClient)({
      restClient, redispatch, logger,
      resolveRunContext: () => ({ agent: agentRun, sessionKey: "agent:main:main", agentId: "main", config: {}, workspaceDir: "/ws", agentDir: "/ws/agent", timeoutMs: 120_000 }),
      buildTurnPrompt: (turn: PendingTurn) => turn.promptText?.trim()
        ? `[Chorus] A human sent you an instruction in this conversation:\n\n${turn.promptText}`
        : `[Chorus] ${GENERAL} (session ${turn.sessionId}). Review the latest comments and respond.`,
    });
    onControl = (parts["control-handler.ts"].createControlHandler as (options: object) => (event: object) => void)({
      connectionState, hooks: daemonClient.controlHooks, logger,
    });
    router = new (parts["event-router.ts"].ChorusEventRouter as new (options: object) => { dispatch(event: object): void })({
      mcpClient: { callTool }, logger, lineage,
      wake: (prompt: string, contextKey: string, attribution?: Omit<WakeRequest, "prompt" | "contextKey">) => {
        void daemonClient.runWake({ prompt, contextKey, ...attribution });
      },
    });
    bus.eventBus.on(bus.controlEventName(handle.uuid), (event) => { if (streamUp) onControl(event); });
    // What the events route sends to a connection without the recovery protocol: the event without its turn.
    bus.eventBus.on(`notification:agent:${agent.actorUuid}`, ({ wakeContext: _context, turnUuid: _turn, wakeRecoveryOnly, ...event }) => {
      if (streamUp && !wakeRecoveryOnly) router.dispatch(event);
    });
  };

  /** Long enough for the plugin to have started anything it was going to start. */
  const settle = () => new Promise((done) => setTimeout(done, 400));
  const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 8_000, interval: 20 });
  const newTask = async (data: object = {}): Promise<About> => ({ type: "task", uuid: (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "open", createdByUuid: w.person.actorUuid, ...data,
  } })).uuid });
  const mention = (about: About, message = "Look at the export") => notifications.createReturningTurn({
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, recipientType: "agent", recipientUuid: agent.actorUuid,
    entityType: about.type, entityUuid: about.uuid, entityTitle: "Export", projectName: "project", action: "mentioned", message,
    actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
  });
  const away = async () => {
    streamUp = false;
    await connections.markDisconnected(w.companyUuid, handle);
    await executions.reconcileOffline(w.companyUuid, handle);
  };
  /** The plugin's stream is back: the same connection, and its sweep of the turns that wait for it. */
  const back = async () => {
    const { uuid } = handle;
    await register();
    expect(handle.uuid).toBe(uuid);
    streamUp = true;
    await daemonClient.onReconnect();
    await settle();
  };
  const turns = () => db.daemonSessionTurn.findMany({ where: { session: { companyUuid: w.companyUuid } }, orderBy: { createdAt: "asc" } });
  const statuses = async () => (await turns()).map(({ status }) => status);
  /** The message comes while the plugin is away; then the plugin is back and the server's pass runs. */
  const missedWhileAway = async (about: About, before: () => Promise<unknown> = async () => {}) => {
    await away();
    expect((await mention(about)).turn).toBeNull();
    await before();
    await back();
    expect(prompts).toEqual([]);
    await missed.pollMissedWakes();
    await until(() => expect(prompts.length).toBeGreaterThan(0));
    await settle();
  };

  const abouts: [string, () => Promise<About>][] = [
    ["an idea", async () => ({ type: "idea", uuid: ideaUuid })],
    ["a task without an idea", () => newTask()],
    ["a task of an idea", async () => newTask({ proposalUuid: await w.newProposal([ideaUuid], { status: "approved" }) })],
    ["a task of an idea that is assigned to the agent", async () => newTask({
      proposalUuid: await w.newProposal([ideaUuid], { status: "approved" }), status: "in_progress", assigneeType: "agent", assigneeUuid: agent.actorUuid,
    })],
  ];

  describe.each(abouts)("on %s", (_name, make) => {
    it("unread: one run with the message's own prompt, and none more after the next reconnect", async () => {
      await missedWhileAway(await make());
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(OWN);
      expect(prompts[0]).not.toContain(GENERAL);
      expect(await statuses()).toEqual(["ended"]);

      await away();
      await back();
      await missed.pollMissedWakes();
      await settle();
      expect(prompts).toHaveLength(1);
      expect(await statuses()).toEqual(["ended"]);
    });

    it("read in the meantime: one run with the general prompt", async () => {
      await missedWhileAway(await make(), () => db.notification.updateMany({ where: { recipientUuid: agent.actorUuid }, data: { readAt: new Date() } }));
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(GENERAL);
      expect(await statuses()).toEqual(["ended"]);
    });
  });

  it("unread, but older than the 50 newest unread messages: one run", async () => {
    const other = await newTask();
    await missedWhileAway({ type: "idea", uuid: ideaUuid }, () => db.notification.createMany({ data: Array.from({ length: 50 }, (_, index) => ({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, recipientType: "agent", recipientUuid: agent.actorUuid,
      entityType: "task", entityUuid: other.uuid, entityTitle: "Build", projectName: "project", action: "comment_added", message: `Note ${index}`,
      actorType: "user", actorUuid: w.person.actorUuid, actorName: "person", createdAt: new Date(Date.now() + 60_000 + index),
    })) }));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(GENERAL);
    expect(await statuses()).toEqual(["ended"]);
  });
});
