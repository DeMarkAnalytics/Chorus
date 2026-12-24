/**
 * Who may control a daemon connection, read where an agent runs and pin work to it, through every
 * route, server action and MCP tool, on a real PostgreSQL. Use ONLY an isolated test database with
 * the current schema:
 * RESEARCH_DATABASE_URL=postgresql://postgres@127.0.0.1:5461/postgres \
 * pnpm exec vitest run src/__tests__/integration/connection-access.database.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PrismaClient } from "../../generated/prisma/client";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, emit: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: state.emit, emitChange: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { POST as control } from "@/app/api/daemon/control/route";
import { POST as resume } from "@/app/api/daemon/resume/route";
import { POST as reportInterrupt } from "@/app/api/daemon/report-interrupt/route";
import { POST as claimTaskRoute } from "@/app/api/tasks/[uuid]/claim/route";
import { POST as claimIdeaRoute } from "@/app/api/ideas/[uuid]/claim/route";
import { GET as wakePreview } from "@/app/api/ideas/[uuid]/wake-preview/route";
import { GET as mentionables } from "@/app/api/mentionables/route";
import * as taskActions from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import * as ideaActions from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { startDevelopmentAction, yoloRequestedAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/stage-advance-actions";
import { claimIdea } from "@/services/idea.service";
import { claimTask } from "@/services/task.service";
import { registerPmTools } from "@/mcp/tools/pm";
import { listVisibleRunningSessionActivities } from "@/services/daemon-session.service";

const url = process.env.RESEARCH_DATABASE_URL;

type Seeded = {
  agent: string; name: string; host: string; cwd: string; instance: string; connection: string; running: string; interrupted: string;
};
type Answer = { status: number; body: unknown };
const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
const request = (method: string, body?: unknown, path = "/api") =>
  new NextRequest(`http://localhost${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const rest = async (response: Promise<Response>): Promise<Answer> => {
  const res = await response;
  return { status: res.status, body: await res.json() };
};

describe.skipIf(!url)("connection access — real PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let projectUuid: string;
  let owner: UserAuthContext;
  let member: UserAuthContext;
  let workspaceAdmin: UserAuthContext;
  let superAdmin: AuthContext;
  let target: Seeded;
  let sibling: Seeded;
  let stranger: Seeded;
  let ownerless: Seeded;
  let ownerlessAdmin: Seeded;

  async function seedAgent(ownerUuid: string | null): Promise<Seeded> {
    const name = `Agent ${randomUUID()}`;
    const host = `host-${randomUUID()}`;
    const cwd = `/work/${randomUUID()}`;
    const agentUuid = (await db.agent.create({ data: { companyUuid, name, ownerUuid, roles: ["admin_agent"] } })).uuid;
    const instance = (await db.agentInstance.create({ data: { companyUuid, agentUuid, host, cwd } })).uuid;
    const connection = (await db.daemonConnection.create({
      data: { companyUuid, agentUuid, clientType: "claude_code", host, cwd, status: "online", agentInstanceUuid: instance },
    })).uuid;
    const execution = async (extra: object) => (await db.daemonExecution.create({
      data: { companyUuid, agentUuid, connectionUuid: connection, entityType: "task", entityUuid: randomUUID(), status: "running", ...extra },
    })).entityUuid;
    return {
      agent: agentUuid, name, host, cwd, instance, connection,
      running: await execution({}),
      interrupted: await execution({ status: "interrupted", interruptedReason: "user" }),
    };
  }
  const agentAuth = (
    agent: Seeded, ownerUuid: string | null, roles: AgentAuthContext["roles"] = ["admin_agent"],
  ): AgentAuthContext => ({
    type: "agent", companyUuid, actorUuid: agent.agent, ownerUuid: ownerUuid ?? undefined, agentName: agent.name,
    roles, permissions: [...computeEffectivePermissions(roles, [])],
  });
  const newTask = async (extra = {}) => (await db.task.create({
    data: { companyUuid, projectUuid, title: "T", createdByUuid: owner.actorUuid, ...extra },
  })).uuid;
  const newIdea = async (extra = {}) => (await db.idea.create({
    data: { companyUuid, projectUuid, title: "I", createdByUuid: owner.actorUuid, ...extra },
  })).uuid;
  const rows = () => Promise.all([
    db.daemonExecution.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.task.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.idea.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.activity.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
  ]);

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url });
    state.db = db = new PrismaClient({ adapter: new PrismaPg(pool) });
  });
  afterAll(async () => { await db.$disconnect(); await pool.end(); });

  beforeEach(async () => {
    companyUuid = (await db.company.create({ data: { name: `Connections ${randomUUID()}`, localAuthEnabled: true } })).uuid;
    const user = async (workspaceAdmin = false): Promise<UserAuthContext> => ({
      type: "user", companyUuid, localAuthEnabled: true, workspaceAdmin,
      actorUuid: (await db.user.create({ data: { companyUuid, oidcSub: randomUUID() } })).uuid,
    });
    owner = await user();
    member = await user();
    workspaceAdmin = await user(true);
    superAdmin = { type: "super_admin", companyUuid, actorUuid: randomUUID() } as AuthContext;
    projectUuid = (await db.project.create({ data: { companyUuid, name: "P" } })).uuid;
    target = await seedAgent(owner.actorUuid);
    sibling = await seedAgent(owner.actorUuid);
    stranger = await seedAgent(member.actorUuid);
    ownerless = await seedAgent(null);
    ownerlessAdmin = await seedAgent(null);
    state.emit.mockClear();
  });

  // Undelivered assignments would be picked up by other suites that share the database.
  afterEach(() => db.activity.deleteMany({ where: { companyUuid } }));

  const routes: Record<"interrupt" | "resume" | "report", (at: Seeded) => Promise<Answer>> = {
    interrupt: (at) => rest(control(request("POST", {
      command: "interrupt", targetConnectionUuid: at.connection, entityType: "task", entityUuid: at.running,
    }), params({}))),
    resume: (at) => rest(resume(request("POST", {
      connectionUuid: at.connection, entityType: "task", entityUuid: at.interrupted,
    }), params({}))),
    report: (at) => rest(reportInterrupt(request("POST", {
      connectionUuid: at.connection, entityType: "task", entityUuid: at.running, reason: "user",
    }), params({}))),
  };
  type Route = keyof typeof routes;
  const all = Object.keys(routes) as Route[];

  describe.each(all)("%s", (route) => {
    async function expectRefused(auth: AuthContext, at: Seeded) {
      state.auth = auth;
      const before = await rows();
      expect(await routes[route](at)).toMatchObject({ status: 403 });
      expect(state.emit).not.toHaveBeenCalled();
      expect(await rows()).toEqual(before);
    }

    it("is allowed for the owner, a same-owner task:admin agent and a super admin", async () => {
      for (const auth of [owner, agentAuth(sibling, owner.actorUuid), superAdmin]) {
        const fresh = await seedAgent(owner.actorUuid);
        state.auth = auth;
        state.emit.mockClear();
        expect(await routes[route](fresh)).toMatchObject({ status: 200 });
        expect(state.emit).toHaveBeenCalled();
      }
    });

    it("is refused for everyone else, with nothing published or written", async () => {
      await expectRefused(member, target);
      await expectRefused(workspaceAdmin, target);
      await expectRefused(agentAuth(stranger, member.actorUuid), target);
      await expectRefused(agentAuth(sibling, owner.actorUuid, ["developer_agent"]), target);
    });

    it("is refused when either agent, or both, have no owner", async () => {
      await expectRefused(agentAuth(ownerlessAdmin, null), target);
      await expectRefused(agentAuth(sibling, owner.actorUuid), ownerless);
      await expectRefused(agentAuth(ownerlessAdmin, null), ownerless);
    });

    it("answers 404 for an unknown connection and one in another company", async () => {
      state.auth = owner;
      expect(await routes[route]({ ...target, connection: randomUUID() })).toMatchObject({ status: 404 });
      state.auth = { ...superAdmin, companyUuid: randomUUID() };
      expect(await routes[route](target)).toMatchObject({ status: 404 });
      expect(state.emit).not.toHaveBeenCalled();
    });
  });

  it.each([["an owned", true], ["an ownerless", false]])("%s agent without task:admin reports its own interrupt only", async (_name, hasOwner) => {
    const self = hasOwner ? target : ownerless;
    state.auth = agentAuth(self, hasOwner ? owner.actorUuid : null, ["developer_agent"]);
    expect(await routes.report(self)).toMatchObject({ status: 200 });
    expect(await db.daemonExecution.findFirst({ where: { entityUuid: self.running } }))
      .toMatchObject({ status: "interrupted", interruptedReason: "user" });
    for (const other of [sibling, stranger, hasOwner ? ownerless : ownerlessAdmin]) {
      expect(await routes.report(other)).toMatchObject({ status: 403 });
    }
    expect(await routes.interrupt(self)).toMatchObject({ status: 403 });
    expect(await routes.resume(self)).toMatchObject({ status: 403 });
  });

  // One entry per way to send an instance ID for a task or an idea.
  type Pin = {
    kind: "task" | "idea";
    actor: "user" | "agent";
    needsPin?: boolean;
    run: (uuid: string, agent: string, instance?: string) => Promise<unknown>;
    refused: object;
  };
  const tool = (name: string, args: object) => {
    const handlers: Record<string, (args: object) => Promise<unknown>> = {};
    registerPmTools({
      registerTool: (id: string, _meta: unknown, handler: (args: object) => Promise<unknown>) => { handlers[id] = handler; },
    } as unknown as McpServer, state.auth as AgentAuthContext);
    return handlers[name](args);
  };
  const pins: Record<string, Pin> = {
    "task action": {
      kind: "task", actor: "user", refused: { success: false, error: "Failed to claim task" },
      run: (uuid, agent, instance) => taskActions.claimTaskToAgentAction(uuid, agent, instance),
    },
    "idea action": {
      kind: "idea", actor: "user", refused: { success: false, error: "Failed to claim idea" },
      run: (uuid, agent, instance) => ideaActions.claimIdeaToAgentAction(uuid, agent, instance),
    },
    "task re-pin action": {
      kind: "task", actor: "user", needsPin: true, refused: { success: false, error: "Failed to reassign task" },
      run: (uuid, agent, instance) => taskActions.reassignTaskInstanceNoWakeAction(uuid, agent, instance!),
    },
    "idea re-pin action": {
      kind: "idea", actor: "user", needsPin: true, refused: { success: false, error: "Failed to reassign idea" },
      run: (uuid, agent, instance) => ideaActions.reassignIdeaInstanceNoWakeAction(uuid, agent, instance!),
    },
    "task route": {
      kind: "task", actor: "user", refused: { status: 400 },
      run: (uuid, agentUuid, instanceUuid) =>
        rest(claimTaskRoute(request("POST", { agentUuid, instanceUuid }), params({ uuid }))),
    },
    "idea route": {
      kind: "idea", actor: "user", refused: { status: 400 },
      run: (uuid, agentUuid, instanceUuid) =>
        rest(claimIdeaRoute(request("POST", { agentUuid, instanceUuid }), params({ uuid }))),
    },
    "task tool": {
      kind: "task", actor: "agent", refused: { isError: true },
      run: (taskUuid, agentUuid, instanceUuid) => tool("chorus_pm_assign_task", { taskUuid, agentUuid, instanceUuid }),
    },
    "idea tool": {
      kind: "idea", actor: "agent", refused: { isError: true },
      run: (ideaUuid, assigneeUuid, instanceUuid) =>
        tool("chorus_pm_assign_idea", { ideaUuid, assigneeType: "agent", assigneeUuid, instanceUuid }),
    },
  };

  describe.each(Object.entries(pins))("instance pin through the %s", (_name, { kind, actor, needsPin, run, refused }) => {
    const create = () => (kind === "task" ? newTask() : newIdea());
    const assignee = (uuid: string) => (kind === "task"
      ? db.task.findUnique({ where: { uuid }, select: { assigneeType: true, assigneeUuid: true } })
      : db.idea.findUnique({ where: { uuid }, select: { assigneeType: true, assigneeUuid: true } }));

    it("is saved for a caller who may manage the agent", async () => {
      const callers = actor === "user" ? [owner, workspaceAdmin] : [agentAuth(sibling, owner.actorUuid), agentAuth(target, owner.actorUuid)];
      for (const caller of callers) {
        state.auth = caller;
        const uuid = await create();
        await run(uuid, target.agent, target.instance);
        expect(await assignee(uuid)).toEqual({ assigneeType: "agent_instance", assigneeUuid: target.instance });
      }
    });

    it("is refused like an unknown instance for anyone else, with nothing written", async () => {
      const uuid = await create();
      const callers = actor === "user" ? [member] : [agentAuth(stranger, member.actorUuid), agentAuth(ownerlessAdmin, null)];
      for (const caller of callers) {
        state.auth = caller;
        for (const at of actor === "agent" ? [target, ownerless] : [target]) {
          const before = await rows();
          const answer = await run(uuid, at.agent, at.instance);
          expect(answer).toMatchObject(refused);
          expect(await run(uuid, at.agent, randomUUID())).toEqual(answer);
          expect(await rows()).toEqual(before);
        }
      }
    });

    it("must be one of the named agent's own instances", async () => {
      state.auth = actor === "user" ? owner : agentAuth(target, owner.actorUuid);
      const uuid = await create();
      expect(await run(uuid, target.agent, sibling.instance)).toMatchObject(refused);
      expect(await assignee(uuid)).toEqual({ assigneeType: null, assigneeUuid: null });
    });

    it.skipIf(needsPin)("is not needed: anyone may still assign the agent", async () => {
      state.auth = actor === "user" ? member : agentAuth(stranger, member.actorUuid);
      const uuid = await create();
      await run(uuid, target.agent);
      expect(await assignee(uuid)).toEqual({ assigneeType: "agent", assigneeUuid: target.agent });
    });
  });

  it.each(["task", "idea"] as const)("the %s claim route accepts only a string as an instance or agent ID", async (kind) => {
    state.auth = owner;
    const uuid = kind === "task" ? await newTask() : await newIdea();
    const claim = (body: object) =>
      rest((kind === "task" ? claimTaskRoute : claimIdeaRoute)(request("POST", body), params({ uuid })));
    const before = await rows();
    for (const value of [{ startsWith: "" }, { not: target.instance }, [target.instance], 1, true]) {
      expect(await claim({ agentUuid: target.agent, instanceUuid: value })).toMatchObject({ status: 400 });
      expect(await claim({ agentUuid: value })).toMatchObject({ status: 400 });
    }
    expect(await rows()).toEqual(before);
    expect(await claim({ agentUuid: target.agent, instanceUuid: "" })).toMatchObject({ status: 200 });
  });

  it("the claim services refuse an instance of another agent", async () => {
    const claim = { companyUuid, assigneeType: "agent", assigneeUuid: target.agent, instanceUuid: sibling.instance };
    await expect(claimTask({ ...claim, taskUuid: await newTask() })).rejects.toThrow("Agent instance not found");
    await expect(claimIdea({ ...claim, ideaUuid: await newIdea() })).rejects.toThrow("Agent instance not found");
  });

  it.each([["start development", startDevelopmentAction], ["yolo", yoloRequestedAction]])(
    "%s takes a one-off folder only for the agent it was validated for",
    async (_name, advance) => {
      const validated = async (at: Seeded, user: UserAuthContext) => (await db.daemonDirectoryRequest.create({
        data: {
          companyUuid, callerUserUuid: user.actorUuid, agentUuid: at.agent, targetConnectionUuid: at.connection,
          operation: "validate", status: "success", limit: 1, completedAt: new Date(), deadlineAt: new Date(),
          result: { normalizedPath: "/one-off" },
        },
      })).uuid;
      const idea = await newIdea({ status: "elaborated", assigneeType: "agent", assigneeUuid: target.agent });
      const proposal = await db.proposal.create({
        data: {
          companyUuid, projectUuid, title: "P", inputType: "idea", inputUuids: [idea], status: "approved",
          createdByUuid: owner.actorUuid,
        },
      });
      await newTask({ proposalUuid: proposal.uuid });

      state.auth = member;
      const before = await rows();
      const other = { agentUuid: stranger.agent, validationRequestUuid: await validated(stranger, member) };
      expect(await advance(idea, other)).toEqual({ success: false, errorCode: "unknown" });
      expect(await rows()).toEqual(before);

      state.auth = owner;
      expect(await advance(idea, { agentUuid: target.agent, validationRequestUuid: await validated(target, owner) }))
        .toEqual({ success: true });
      expect(await db.activity.findFirst({ where: { targetUuid: idea } }))
        .toMatchObject({ value: { resolvedRuntimeCwd: "/one-off", resolvedCwdHost: target.host } });
    },
  );

  describe.each([
    ["task", taskActions.getAgentInstancesAction],
    ["idea", ideaActions.getAgentInstancesAction],
  ])("%s assign dialog", (_kind, getInstances) => {
    it("lists the folders for a user who may manage the agent", async () => {
      for (const user of [owner, workspaceAdmin]) {
        state.auth = user;
        expect(await getInstances(target.agent, projectUuid)).toMatchObject({
          canPin: true,
          instances: [{ connectionUuid: target.connection, agentInstanceUuid: target.instance, host: target.host, cwd: target.cwd }],
        });
      }
    });

    it("returns nothing about where another user's agent runs", async () => {
      state.auth = member;
      const nothing = { canPin: false, instances: [], resolvedTarget: null };
      for (const at of [target, ownerless]) {
        expect(await getInstances(at.agent, projectUuid)).toEqual(nothing);
        expect(await getInstances(at.agent)).toEqual(nothing);
      }
    });
  });

  it("keeps the project's fixed folder ahead of the instance the client sends", async () => {
    await db.projectAgentCwdPreference.create({
      data: {
        companyUuid, userUuid: owner.actorUuid, projectUuid, agentUuid: target.agent,
        host: target.host, cwd: target.cwd, anchorAgentInstanceUuid: target.instance,
      },
    });
    state.auth = owner;
    const fixed = { assigneeType: "agent_instance", assigneeUuid: target.instance, cwdSource: "project_fixed" };
    const task = await newTask();
    expect(await taskActions.claimTaskToAgentAction(task, target.agent, sibling.instance)).toMatchObject({ success: true });
    expect(await db.task.findUnique({ where: { uuid: task } })).toMatchObject(fixed);
    const idea = await newIdea();
    expect(await ideaActions.claimIdeaToAgentAction(idea, target.agent, sibling.instance)).toMatchObject({ success: true });
    expect(await db.idea.findUnique({ where: { uuid: idea } })).toMatchObject(fixed);
    expect(await taskActions.getAgentInstancesAction(target.agent, projectUuid))
      .toMatchObject({ canPin: true, resolvedTarget: { source: "project_fixed", cwd: target.cwd } });
  });

  it("previews a wake with the folders only for a user who may manage the agent", async () => {
    const uuid = await newIdea({ assigneeType: "agent", assigneeUuid: target.agent });
    const preview = () => rest(wakePreview(request("GET"), params({ uuid })));
    state.auth = owner;
    expect(await preview()).toMatchObject({
      status: 200, body: { data: { outcome: "auto_pin", onlineInstances: [{ connectionUuid: target.connection }] } },
    });
    state.auth = member;
    expect((await preview()).body).toMatchObject({
      data: { outcome: "direct", assigneeAgentUuid: target.agent, onlineInstances: [] },
    });
    expect((await preview()).body).not.toHaveProperty("data.resolvedTarget");
  });

  it("names a session's connection only to a user who can open it", async () => {
    const session = await db.daemonSession.create({
      data: { companyUuid, agentUuid: target.agent, sessionId: randomUUID(), originConnectionUuid: target.connection },
    });
    await db.daemonSessionTurn.create({ data: { sessionUuid: session.uuid, seq: 1, trigger: "human_instruction", status: "running" } });
    const seenBy = (auth: AuthContext) => listVisibleRunningSessionActivities(auth);
    expect(await seenBy(owner)).toMatchObject([{ agentUuid: target.agent, canOpen: true, originConnectionUuid: target.connection }]);
    for (const auth of [member, workspaceAdmin]) {
      expect(await seenBy(auth)).toMatchObject([{ agentUuid: target.agent, canOpen: false, originConnectionUuid: null }]);
    }
  });

  it("shows an agent without an owner who the assignee is, but not where it runs", async () => {
    const idea = await newIdea({ assigneeType: "agent_instance", assigneeUuid: target.instance });
    const search = async (auth: AuthContext) => {
      state.auth = auth;
      const path = `/api/mentionables?q=Agent&limit=50&withInstances=1&entityType=idea&entityUuid=${idea}`;
      const { body } = await rest(mentionables(request("GET", undefined, path), params({})));
      return (body as { data: { uuid: string }[] }).data.find((row) => row.uuid === target.agent);
    };
    expect(await search(agentAuth(sibling, owner.actorUuid))).toMatchObject({ isIdeaAssignee: true, ideaPin: { cwd: target.cwd } });
    const seen = await search(agentAuth(ownerlessAdmin, null));
    expect(seen).toMatchObject({ isIdeaAssignee: true });
    expect(seen).not.toHaveProperty("ideaPin");
    expect(seen).not.toHaveProperty("instances");
  });

  it("offers folders in the mention list only for the caller's own agents", async () => {
    const search = async (auth: AuthContext) => {
      state.auth = auth;
      const { body } = await rest(mentionables(request("GET", undefined, `/api/mentionables?q=Agent&limit=50&withInstances=1`), params({})));
      return JSON.stringify(body);
    };
    expect(await search(agentAuth(sibling, owner.actorUuid))).toContain(target.cwd);
    const seen = await search(agentAuth(ownerlessAdmin, null));
    expect(seen).toContain(target.name);
    expect(seen).toContain(ownerlessAdmin.cwd);
    for (const at of [target, stranger, ownerless]) {
      for (const place of [at.cwd, at.host, at.connection, at.instance]) expect(seen).not.toContain(place);
    }
  });
});
