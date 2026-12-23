/**
 * Which folder an agent starts in after a mention or a stage action, through every route, server
 * action and MCP tool, on a real PostgreSQL. Use ONLY an isolated test database with the current
 * schema:
 * RESEARCH_DATABASE_URL=postgresql://postgres@127.0.0.1:5461/postgres \
 * pnpm exec vitest run src/__tests__/integration/wake-target-access.database.integration.test.ts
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

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { POST as postComment } from "@/app/api/comments/route";
import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import { PATCH as patchIdea } from "@/app/api/ideas/[uuid]/route";
import { createCommentAction } from "@/app/(dashboard)/projects/comment-actions";
import { updateIdeaAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import * as taskActions from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import * as ideaActions from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { startDevelopmentAction, yoloRequestedAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/stage-advance-actions";
import { buildMentionMarker } from "@/lib/mention-format";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { listConnectionsForAgent, mayReadConnections } from "@/services/daemon-connection.service";
import { createMentions } from "@/services/mention.service";
import { handleActivity } from "@/services/notification-listener";

const url = process.env.RESEARCH_DATABASE_URL;
const HOST = "shared-host";

type Place = { connection: string; host: string; cwd: string };
type Seeded = { agent: string; name: string; first: Place; chosen: Place };
const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
const request = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api", { method, body: JSON.stringify(body) });

describe.skipIf(!url)("wake target access — real PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let projectUuid: string;
  let owner: UserAuthContext;
  let member: UserAuthContext;
  let workspaceAdmin: UserAuthContext;
  let target: Seeded;
  let sibling: Seeded;
  let stranger: Seeded;
  let ownerless: Seeded;

  /** An agent online in two folders. `first` is where it starts when nobody chooses. */
  async function seedAgent(ownerUuid: string | null): Promise<Seeded> {
    const name = `Agent ${randomUUID()}`;
    const agent = (await db.agent.create({ data: { companyUuid, name, ownerUuid, roles: ["admin_agent"] } })).uuid;
    for (let i = 0; i < 2; i++) {
      const place = { companyUuid, agentUuid: agent, host: HOST, cwd: `/work/${randomUUID()}` };
      const agentInstanceUuid = (await db.agentInstance.create({ data: place })).uuid;
      await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
    }
    const [first, chosen] = (await listConnectionsForAgent(companyUuid, agent))
      .map((row) => ({ connection: row.uuid, host: row.host, cwd: row.cwd! }));
    return { agent, name, first, chosen };
  }
  const agentAuth = (agent: Seeded, ownerUuid?: string): AgentAuthContext => ({
    type: "agent", companyUuid, actorUuid: agent.agent, ownerUuid, agentName: agent.name,
    roles: ["admin_agent"], permissions: [...computeEffectivePermissions(["admin_agent"], [])],
  });
  const newTask = async (extra = {}) => (await db.task.create({
    data: { companyUuid, projectUuid, title: "T", createdByUuid: owner.actorUuid, ...extra },
  })).uuid;
  const newIdea = async (extra = {}) => (await db.idea.create({
    data: { companyUuid, projectUuid, title: "I", createdByUuid: owner.actorUuid, ...extra },
  })).uuid;
  const instanceOf = async (at: Place) =>
    (await db.daemonConnection.findUniqueOrThrow({ where: { uuid: at.connection } })).agentInstanceUuid!;
  const prefer = (user: UserAuthContext, at: Seeded, place: { host: string; cwd: string }) =>
    db.projectAgentCwdPreference.create({
      data: { companyUuid, userUuid: user.actorUuid, projectUuid, agentUuid: at.agent, host: place.host, cwd: place.cwd },
    });
  const tool = (name: string, args: object) => {
    const handlers: Record<string, (args: object) => Promise<unknown>> = {};
    const server = {
      registerTool: (id: string, _meta: unknown, handler: (args: object) => Promise<unknown>) => { handlers[id] = handler; },
    } as unknown as McpServer;
    for (const register of [registerPublicTools, registerPmTools, registerDeveloperTools]) register(server, state.auth as AgentAuthContext);
    return handlers[name](args);
  };

  /** Waits for the agent's one new turn and returns where it starts. */
  async function startOf(agentUuid: string) {
    const turn = await vi.waitFor(async () => {
      const [found, ...rest] = await db.daemonSessionTurn.findMany({
        where: { session: { agentUuid } }, include: { session: true },
      });
      expect(found).toBeDefined();
      expect(rest).toEqual([]);
      return found;
    }, { timeout: 3000, interval: 20 });
    await db.daemonSessionTurn.deleteMany({ where: { session: { agentUuid } } });
    await db.daemonSession.deleteMany({ where: { agentUuid } });
    return { connection: turn.session.originConnectionUuid, cwd: turn.session.runtimeCwd };
  }
  const at = (place: Place) => ({ connection: place.connection, cwd: place.cwd });

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url });
    state.db = db = new PrismaClient({ adapter: new PrismaPg(pool) });
  });
  afterAll(async () => { await db.$disconnect(); await pool.end(); });

  beforeEach(async () => {
    companyUuid = (await db.company.create({ data: { name: `Wakes ${randomUUID()}`, localAuthEnabled: true } })).uuid;
    const user = async (workspaceAdmin = false): Promise<UserAuthContext> => ({
      type: "user", companyUuid, localAuthEnabled: true, workspaceAdmin,
      actorUuid: (await db.user.create({ data: { companyUuid, oidcSub: randomUUID() } })).uuid,
    });
    owner = await user();
    member = await user();
    workspaceAdmin = await user(true);
    projectUuid = (await db.project.create({ data: { companyUuid, name: "P" } })).uuid;
    target = await seedAgent(owner.actorUuid);
    sibling = await seedAgent(owner.actorUuid);
    stranger = await seedAgent(member.actorUuid);
    ownerless = await seedAgent(null);
  });

  // Undelivered assignments would be picked up by other suites that share the database.
  afterEach(() => db.activity.deleteMany({ where: { companyUuid } }));

  // One entry per way to post a mention.
  type Way = { source: "comment" | "task" | "idea"; actor: "user" | "agent"; post: (text: string) => Promise<unknown> };
  const ways: Record<string, Way> = {
    "comment action": { source: "comment", actor: "user", post: async (text) => createCommentAction("task", await newTask(), text) },
    "comment route": {
      source: "comment", actor: "user",
      post: async (content) => postComment(request("POST", { targetType: "task", targetUuid: await newTask(), content }), params({})),
    },
    "comment tool": {
      source: "comment", actor: "agent",
      post: async (content) => tool("chorus_add_comment", { targetType: "task", targetUuid: await newTask(), content }),
    },
    "work report tool": {
      source: "comment", actor: "agent",
      post: async (report) => tool("chorus_report_work", {
        report, taskUuid: await newTask({ status: "assigned", assigneeType: "agent", assigneeUuid: (state.auth as AuthContext).actorUuid }),
      }),
    },
    "task edit action": {
      source: "task", actor: "user",
      post: async (description) => taskActions.updateTaskFieldsAction({ taskUuid: await newTask(), projectUuid, title: "T", description }),
    },
    "task edit route": {
      source: "task", actor: "user",
      post: async (description) => patchTask(request("PATCH", { description }), params({ uuid: await newTask() })),
    },
    "task edit tool": {
      source: "task", actor: "agent",
      post: async (description) => tool("chorus_update_task", { taskUuid: await newTask(), description }),
    },
    "idea edit action": {
      source: "idea", actor: "user",
      post: async (content) => updateIdeaAction({ ideaUuid: await newIdea(), projectUuid, title: "I", content }),
    },
    "idea edit route": {
      source: "idea", actor: "user",
      post: async (content) => patchIdea(request("PATCH", { content }), params({ uuid: await newIdea() })),
    },
    "idea edit tool": {
      source: "idea", actor: "agent",
      post: async (content) => tool("chorus_edit_idea", { ideaUuid: await newIdea({ createdByUuid: (state.auth as AuthContext).actorUuid }), content }),
    },
  };
  const mention = (to: Seeded, place?: { host: string; cwd: string }, runtime = false) =>
    `cc ${buildMentionMarker("Bot", "agent", to.agent, place?.host, place?.cwd, runtime)}`;

  describe.each(Object.entries(ways))("a mention through the %s", (_name, { source, actor, post }) => {
    it("starts the agent in the folder when the author may pin work to it", async () => {
      for (const author of actor === "user" ? [owner, workspaceAdmin] : [agentAuth(sibling, owner.actorUuid)]) {
        state.auth = author;
        await post(mention(target, target.chosen));
        expect(await startOf(target.agent)).toEqual(at(target.chosen));
      }
    });

    it("is delivered like one without a folder for anyone else", async () => {
      const authors = actor === "user" ? [member] : [agentAuth(stranger, member.actorUuid), agentAuth(ownerless)];
      for (const author of authors) {
        state.auth = author;
        await post(mention(target));
        const without = await startOf(target.agent);
        expect(without).toEqual(at(target.first));
        await post(mention(target, target.chosen));
        expect(await startOf(target.agent)).toEqual(without);
      }
      const count = authors.length * 2;
      expect(await db.notification.count({ where: { recipientUuid: target.agent, action: "mentioned" } })).toBe(count);
      expect(await db.mention.count({ where: { mentionedUuid: target.agent, sourceType: source } })).toBe(count);
    });
  });

  describe("a mention", () => {
    const comment = async (author: AuthContext, text: string, idea?: string) => {
      state.auth = author;
      expect(await createCommentAction(idea ? "idea" : "task", idea ?? await newTask(), text)).toMatchObject({ success: true });
    };

    it("without the author's sign-in context ignores the folder", async () => {
      await createMentions({
        companyUuid, projectUuid, sourceType: "task", sourceUuid: await newTask(), entityTitle: "T",
        content: mention(target, target.chosen), actorType: "user", actorUuid: owner.actorUuid,
      });
      expect(await startOf(target.agent)).toEqual(at(target.first));
    });

    it("lets an agent choose its own folder by rule, but still never wakes its author", async () => {
      const self = agentAuth(target, owner.actorUuid);
      expect(await mayReadConnections(self, target.agent)).toBe(true);
      expect(await mayReadConnections(agentAuth(ownerless), ownerless.agent)).toBe(true);
      state.auth = self;
      await ways["comment tool"].post(`${mention(target, target.chosen)} ${mention(sibling, sibling.chosen)}`);
      expect(await startOf(sibling.agent)).toEqual(at(sibling.chosen));
      expect(await db.notification.count({ where: { recipientUuid: target.agent } })).toBe(0);
    });

    it("in a review request's note follows the same rule", async () => {
      for (const [asker, other, place] of [
        [agentAuth(sibling, owner.actorUuid), stranger, target.chosen], [agentAuth(stranger, member.actorUuid), sibling, target.first],
      ] as const) {
        const idea = await newIdea({ assigneeType: "agent", assigneeUuid: asker.actorUuid });
        state.auth = asker;
        await tool("chorus_request_review", {
          targetType: "idea", targetUuid: idea, reviewerUuid: other.agent, round: 1, note: mention(target, target.chosen),
        });
        expect(await startOf(target.agent)).toEqual(at(place));
        await startOf(other.agent);
      }
    });

    it("quoted in a review request, from a title or a name, is not delivered", async () => {
      const text = mention(target, target.chosen);
      const asker = agentAuth(sibling, owner.actorUuid);
      const rename = (agent: Seeded, name: string) => db.agent.update({ where: { uuid: agent.agent }, data: { name } });
      const recipient = await seedAgent(member.actorUuid);
      const review = async (title: string) => {
        state.auth = asker;
        const targetUuid = await newIdea({ title, assigneeType: "agent", assigneeUuid: recipient.agent });
        await tool("chorus_request_review", { targetType: "idea", targetUuid, reviewerUuid: stranger.agent, round: 1 });
        expect(await startOf(stranger.agent)).toEqual(at(stranger.first));
        expect(await db.notification.count({ where: { recipientUuid: target.agent } })).toBe(0);
      };
      await review(text);
      await rename(recipient, text);
      await review("I");
      await rename(recipient, "R");
      await rename(stranger, `x${text.slice(text.indexOf("]"))} @[y`);
      await review("I");
    });

    it.each(["task edit route", "idea edit route"])("already in the text is not delivered again by the %s", async (way) => {
      const others = Array.from({ length: 10 }, () => buildMentionMarker("X", "agent", randomUUID())).join(" ");
      // The second text holds the old mention past the limit of 10; the edit moves it within.
      for (const before of ["", others]) {
        const old = mention(target, target.chosen);
        const add = mention(sibling, sibling.chosen);
        state.auth = owner;
        await (way === "task edit route"
          ? patchTask(request("PATCH", { description: `${old} ${add}` }), params({ uuid: await newTask({ description: `${before} ${old}` }) }))
          : patchIdea(request("PATCH", { content: `${old} ${add}` }), params({ uuid: await newIdea({ content: `${before} ${old}` }) })));
        expect(await startOf(sibling.agent)).toEqual(at(sibling.chosen));
        expect(await db.notification.count({ where: { recipientUuid: target.agent } })).toBe(0);
      }
    });

    it("keeps the idea's own pin, whoever the author is and whatever folder they name", async () => {
      const idea = () => instanceOf(target.chosen).then((assigneeUuid) => newIdea({ assigneeType: "agent_instance", assigneeUuid }));
      for (const [author, text] of [
        [owner, mention(target)], [member, mention(target)], [member, mention(target, target.first)],
      ] as const) {
        await comment(author, text, await idea());
        expect(await startOf(target.agent)).toEqual(at(target.chosen));
      }
    });

    it("keeps the agent owner's fixed folder", async () => {
      await prefer(owner, target, target.chosen);
      for (const [author, text] of [
        [owner, mention(target)], [member, mention(target)], [member, mention(target, target.first)],
        [member, mention(target, target.first, true)],
      ] as const) {
        await comment(author, text);
        // A fixed folder is routed by host, so any of the agent's connections there may run it.
        expect(await startOf(target.agent)).toMatchObject({ cwd: target.chosen.cwd });
      }
    });

    it("with a fixed-folder marker uses the author's own setting, not the folder in the text", async () => {
      await prefer(owner, target, { host: HOST, cwd: "/fixed" });
      await comment(owner, mention(target, { host: HOST, cwd: "/other" }, true));
      expect(await startOf(target.agent)).toMatchObject({ cwd: "/fixed" });
    });
  });

  // One entry per stage action that stores a folder. `choose` sets the folder up; `run` stores it.
  const oneOff = async () => ({
    agentUuid: target.agent,
    validationRequestUuid: (await db.daemonDirectoryRequest.create({
      data: {
        companyUuid, callerUserUuid: owner.actorUuid, agentUuid: target.agent, targetConnectionUuid: target.chosen.connection,
        operation: "validate", status: "success", limit: 1, completedAt: new Date(), deadlineAt: new Date(),
        result: { normalizedPath: "/picked" },
      },
    })).uuid,
  });
  const fixed = () => prefer(owner, target, { host: HOST, cwd: "/picked" });
  const anchored = async () => newIdea({
    status: "elaborated", assigneeType: "agent_instance", assigneeUuid: await instanceOf(target.chosen),
    cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/picked",
  });
  const assigned = () => newIdea({ status: "elaborated", assigneeType: "agent", assigneeUuid: target.agent });
  const withTasks = async (idea: string) => {
    const { uuid: proposalUuid } = await db.proposal.create({
      data: { companyUuid, projectUuid, title: "P", inputType: "idea", inputUuids: [idea], status: "approved", createdByUuid: owner.actorUuid },
    });
    await newTask({ proposalUuid });
    return idea;
  };
  const stages: Record<string, { kind: "task" | "idea"; run: () => Promise<{ uuid: string; answer: unknown }> }> = {
    "assign idea (fixed folder)": {
      kind: "idea",
      run: async () => { await fixed(); const uuid = await newIdea(); return { uuid, answer: await ideaActions.claimIdeaToAgentAction(uuid, target.agent) }; },
    },
    "assign task (fixed folder)": {
      kind: "task",
      run: async () => { await fixed(); const uuid = await newTask(); return { uuid, answer: await taskActions.claimTaskToAgentAction(uuid, target.agent) }; },
    },
    "assign idea tool (fixed folder)": {
      kind: "idea",
      run: async () => {
        await fixed();
        const uuid = await newIdea();
        state.auth = agentAuth(sibling, owner.actorUuid);
        await tool("chorus_pm_assign_idea", { ideaUuid: uuid, assigneeType: "agent", assigneeUuid: target.agent });
        return { uuid, answer: { success: true } };
      },
    },
    "start development (fixed folder)": {
      kind: "idea", run: async () => { const uuid = await withTasks(await anchored()); return { uuid, answer: await startDevelopmentAction(uuid) }; },
    },
    "start development (one-off folder)": {
      kind: "idea", run: async () => { const uuid = await withTasks(await assigned()); return { uuid, answer: await startDevelopmentAction(uuid, await oneOff()) }; },
    },
    "yolo (fixed folder)": {
      kind: "idea", run: async () => { const uuid = await anchored(); return { uuid, answer: await yoloRequestedAction(uuid) }; },
    },
    "yolo (one-off folder)": {
      kind: "idea", run: async () => { const uuid = await assigned(); return { uuid, answer: await yoloRequestedAction(uuid, await oneOff()) }; },
    },
  };

  describe.each(Object.entries(stages))("%s", (_name, { kind, run }) => {
    async function store() {
      state.auth = owner;
      const { uuid, answer } = await run();
      expect(answer).toMatchObject({ success: true });
      const activity = await db.activity.findFirstOrThrow({ where: { targetUuid: uuid } });
      expect(activity.value).toMatchObject({ resolvedCwdAgentUuid: target.agent, resolvedCwdHost: HOST, resolvedRuntimeCwd: "/picked" });
      const deliver = () => handleActivity({ ...activity, projectUuid, sessionUuid: undefined, sessionName: undefined });
      return { uuid, deliver };
    }

    it("starts the agent in the stored folder", async () => {
      const { deliver } = await store();
      await deliver();
      expect(await startOf(target.agent)).toMatchObject({ cwd: "/picked" });
    });

    it("does not start another agent there after a reassignment", async () => {
      const { uuid, deliver } = await store();
      // Same host, so the stored folder could be used if it were not checked.
      const data = { assigneeType: "agent", assigneeUuid: stranger.agent, cwdSource: null, cwdHost: null, runtimeCwd: null };
      await (kind === "task" ? db.task.update({ where: { uuid }, data }) : db.idea.update({ where: { uuid }, data }));
      await deliver();
      expect(await startOf(stranger.agent)).toEqual(at(stranger.first));
      expect(await db.daemonSession.count({ where: { agentUuid: target.agent } })).toBe(0);
    });
  });
});
