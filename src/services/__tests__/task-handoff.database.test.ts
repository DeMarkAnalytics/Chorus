// Handing an in-progress task to another agent, and releasing one, through the services and the MCP tools.
// Also what the previous owner left open on a task that changes hands while it is only assigned.
// Runs the real services on an in-memory database. With RESEARCH_DATABASE_URL it runs on PostgreSQL too, where
// two calls really overlap; PGlite has one connection, so there they take turns.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
// Nothing listens here: the test hands each recorded activity to the listener itself, so it can count what follows.
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));

import { assignedPermissions, computeEffectivePermissions } from "@/lib/authz/permissions";
import { buildMentionMarker } from "@/lib/mention-format";
import { registerAdminTools } from "@/mcp/tools/admin";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { enablePresence } from "@/mcp/tools/presence";
import * as activityService from "@/services/activity.service";
import { answerRequest, createRequest, withdrawRequest } from "@/services/approval-request.service";
import { recordNotice } from "@/services/external-comms/notice-thread";
import { parseMentions } from "@/services/mention.service";
import { handleActivity } from "@/services/notification-listener";
import { NOTIFICATION_ACTION_TO_TURN_TRIGGER } from "@/services/notification-turn";
import { openRound, resolveRound, withdrawRound } from "@/services/question-round.service";
import { findOpenRoundUuid } from "@/services/question-round-gate";
import * as researchEligibility from "@/services/research-eligibility.service";
import { getResearchEligibility } from "@/services/research-eligibility.service";
import { claimTask, releaseTask, updateTask } from "@/services/task.service";
import { handoffTask, MAX_HANDOFF_REASON_LENGTH, MAX_QUOTED_COMMENT_LENGTH, releaseInProgressTask } from "@/services/task-handoff.service";
import { countLockWaits, mcpTools, startDatabase, startPostgresDatabase } from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `task-handoff-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_handoff", APP), overlaps: true }] : []),
];

const HOST = "shared-host";
const REASON = "Homer reached its plan limit";
type Owner = { assigneeType: string; assigneeUuid: string };
type Refusal = { code: string; status: number; message: string };

describe.each(backends)("hand-off and release of an in-progress task on $name", { timeout: 30_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let companyUuid: string;
  let projectUuid: string;
  let owner: UserAuthContext;
  let member: UserAuthContext;
  /** The agent that works on the task. */
  let homer: AgentAuthContext;
  /** The agent that takes it over. */
  let riker: AgentAuthContext;
  /** A PM agent: it may hand off, but not release. */
  let bob: AgentAuthContext;
  let admin: AgentAuthContext;
  /** An agent that nobody hands anything to. */
  let bystander: AgentAuthContext;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);
  afterEach(() => { vi.restoreAllMocks(); });

  const newUser = async (name: string): Promise<UserAuthContext> => ({
    type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: `${name}-${companyUuid}` } })).uuid,
  });
  const newAgent = async (name: string, roles: string[], ownerUuid = owner.actorUuid, stored = assignedPermissions(roles)): Promise<AgentAuthContext> => {
    const { uuid } = await db.agent.create({ data: { companyUuid, name, ownerUuid, roles, permissions: stored } });
    return {
      type: "agent", companyUuid, actorUuid: uuid, ownerUuid, agentName: name,
      roles: roles as AgentAuthContext["roles"], permissions: [...computeEffectivePermissions(roles, stored)],
    };
  };

  beforeEach(async () => {
    bus.emit.mockClear();
    bus.emitChange.mockClear();
    companyUuid = (await db.company.create({ data: { name: "handoff" } })).uuid;
    // The first user of a company is an automatic admin of some projects, so no caller is the first.
    await newUser("first");
    owner = await newUser("Owner");
    member = await newUser("Member");
    projectUuid = (await db.project.create({ data: { companyUuid, name: "project", createdByUuid: owner.actorUuid } })).uuid;
    homer = await newAgent("Homer", ["developer_agent"]);
    riker = await newAgent("Riker", ["developer_agent"]);
    bob = await newAgent("Bob", ["pm_agent"]);
    admin = await newAgent("Admin", ["admin_agent"]);
    bystander = await newAgent("Bystander", ["developer_agent"]);
  });

  const ownedBy = (agent: AgentAuthContext): Owner => ({ assigneeType: "agent", assigneeUuid: agent.actorUuid });
  const actorOf = (auth: AgentAuthContext | UserAuthContext) => ({ type: auth.type, uuid: auth.actorUuid });
  const marker = (agent: AgentAuthContext) => buildMentionMarker(agent.agentName!, "agent", agent.actorUuid);

  /** A task that its owner has started. */
  async function startedTask(pin: Owner | null = ownedBy(homer), extra: Record<string, unknown> = {}): Promise<string> {
    return (await db.task.create({ data: {
      companyUuid, projectUuid, title: "Build it", description: "Details", status: "in_progress", createdByUuid: owner.actorUuid,
      ...(pin && { ...pin, assignedAt: new Date(), assignedByType: "user", assignedByUuid: owner.actorUuid }),
      ...extra,
    } })).uuid;
  }
  const comment = (taskUuid: string, author: { type: string; uuid: string }, content: string, createdAt = new Date()) =>
    db.comment.create({ data: { companyUuid, targetType: "task", targetUuid: taskUuid, content, authorType: author.type, authorUuid: author.uuid, createdAt } });
  const commentsOf = (taskUuid: string) =>
    db.comment.findMany({ where: { targetType: "task", targetUuid: taskUuid }, orderBy: { id: "asc" } });
  const lastComment = async (taskUuid: string) => (await commentsOf(taskUuid)).at(-1)!;
  const taskRow = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });

  /** Brings the agent online in a folder of the shared host. */
  async function online(agent: AgentAuthContext, cwd: string) {
    const place = { companyUuid, agentUuid: agent.actorUuid, host: HOST, cwd };
    const { uuid: instanceUuid } = await db.agentInstance.create({ data: place });
    const { uuid: connectionUuid } = await db.daemonConnection.create({
      data: { ...place, agentInstanceUuid: instanceUuid, clientType: "claude_code", status: "online" },
    });
    return { instanceUuid, connectionUuid };
  }
  const turnsOf = (agent: AgentAuthContext) =>
    db.daemonSessionTurn.findMany({ where: { session: { agentUuid: agent.actorUuid } }, include: { session: true } });
  /** Turns of this test's company; the database is shared by every test in the file. */
  const turnCount = (where: Record<string, unknown> = {}) =>
    db.daemonSessionTurn.count({ where: { ...where, session: { companyUuid, ...(where.session as object) } } });
  const notificationsOf = (recipient: { actorUuid: string }) =>
    db.notification.findMany({ where: { companyUuid, recipientUuid: recipient.actorUuid }, orderBy: { id: "asc" } });

  /** Runs the listener on every activity the calls recorded, as the running server does. */
  async function deliver() {
    const events = bus.emit.mock.calls.filter(([name]) => name === "activity").map(([, event]) => event);
    bus.emit.mockClear();
    for (const event of events) await handleActivity(event);
  }

  const tools = (auth: AgentAuthContext) => mcpTools((server) => { registerPmTools(server, auth); registerAdminTools(server, auth); });
  const handoffTool = (auth: AgentAuthContext, args: Record<string, unknown>) => tools(auth).call("chorus_pm_handoff_task", args);
  const releaseTool = (auth: AgentAuthContext, args: Record<string, unknown>) => tools(auth).call("chorus_admin_release_task", args);

  const handoff = (taskUuid: string, extra: Partial<Parameters<typeof handoffTask>[0]> = {}) =>
    handoffTask({ companyUuid, taskUuid, agentUuid: riker.actorUuid, reason: REASON, actor: actorOf(bob) as never, auth: bob, ...extra });
  const release = (taskUuid: string, extra: Partial<Parameters<typeof releaseInProgressTask>[0]> = {}) =>
    releaseInProgressTask({ companyUuid, taskUuid, reason: REASON, actor: actorOf(admin) as never, auth: admin, ...extra });
  const refusal = (call: Promise<unknown>): Promise<Refusal | null> =>
    call.then(() => null, (error: Refusal) => ({ code: error.code, status: error.status, message: error.message }));

  /** A task that has an owner who has not started it. */
  const assignedTask = (pin: Owner = ownedBy(homer)) => startedTask(pin, { status: "assigned" });
  /** The ordinary assignment, as the claim route, the task panel and chorus_claim_task make it. */
  const assign = (taskUuid: string, to: AgentAuthContext | UserAuthContext = riker, extra: Partial<Parameters<typeof claimTask>[0]> = {}) =>
    claimTask({
      companyUuid, taskUuid, assigneeType: to.type, assigneeUuid: to.actorUuid, assignedByType: "user", assignedByUuid: owner.actorUuid, ...extra,
    });
  /** A question round on the task that Homer opened; pending unless `extra` says otherwise. */
  const homersRound = (taskUuid: string, extra: { roundNumber?: number; status?: string } = {}) => db.questionRound.create({
    data: { companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid, ...extra },
  });
  const QUESTIONS = [{ id: "q1", text: "Which one?", category: "scope" as const, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }];
  /** A question round that the agent opens through the service, with its owner check. */
  const openRoundAs = (taskUuid: string, by: AgentAuthContext) =>
    openRound({ companyUuid, targetType: "task", targetUuid: taskUuid, questions: QUESTIONS, actor: actorOf(by) });
  /** The owner's own status change, as chorus_update_task makes it. */
  const setStatus = (taskUuid: string, by: AgentAuthContext, status: "in_progress" | "to_verify") =>
    updateTask(taskUuid, { status }, { actorType: "agent", actorUuid: by.actorUuid, auth: by });

  /** An approval request on the task. It goes to the agent's owner, as when no addressee is named. */
  const ask = async (taskUuid: string, by: AgentAuthContext, question = "Merge it?") => (await createRequest({
    companyUuid, actor: actorOf(by), targetType: "task", targetUuid: taskUuid, question,
    options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
  })).request.uuid;
  const answer = (requestUuid: string) => answerRequest({ auth: owner, requestUuid, optionId: "yes" });
  const withdraw = (requestUuid: string, by: AgentAuthContext) => withdrawRequest({ companyUuid, actor: actorOf(by), requestUuid });
  const requestRow = (uuid: string) => db.approvalRequest.findUniqueOrThrow({ where: { uuid } });
  /** Who an answer told, and which of them it started. */
  const answerNotices = async (requestUuid: string) => Promise.all(
    (await db.notification.findMany({ where: { companyUuid, approvalRequestUuid: requestUuid, action: "mentioned" } })).map(async (notice) => ({
      to: notice.recipientUuid, turns: await turnCount({ wakeNotificationUuid: notice.uuid }),
    })),
  );

  describe("what the task keeps", () => {
    /** A task with everything that must survive, and a snapshot of it. */
    async function fullTask() {
      const idea = (await db.idea.create({ data: { companyUuid, projectUuid, title: "Idea", createdByUuid: owner.actorUuid } })).uuid;
      const proposalUuid = (await db.proposal.create({ data: {
        companyUuid, projectUuid, title: "Proposal", inputType: "idea", inputUuids: [idea], status: "approved",
        createdByUuid: owner.actorUuid, createdByType: "user",
      } })).uuid;
      const taskUuid = await startedTask(ownedBy(homer), { proposalUuid, priority: "high", storyPoints: 5 });
      const other = async () => (await db.task.create({ data: { companyUuid, projectUuid, title: "Other", createdByUuid: owner.actorUuid } })).uuid;
      await db.taskDependency.create({ data: { taskUuid, dependsOnUuid: await other() } });
      await db.taskDependency.create({ data: { taskUuid: await other(), dependsOnUuid: taskUuid } });
      await db.acceptanceCriterion.createMany({ data: [
        { taskUuid, description: "It works", sortOrder: 0, devStatus: "passed", devEvidence: "ran it", devMarkedByType: "agent", devMarkedBy: homer.actorUuid, devMarkedAt: new Date() },
        { taskUuid, description: "It is documented", sortOrder: 1, required: false },
      ] });
      await db.referenceArtifact.create({ data: {
        companyUuid, targetType: "task", targetUuid: taskUuid, type: "issue_pr", url: "https://example.test/pr/1", title: "PR 1",
        createdByType: "agent", createdByUuid: homer.actorUuid,
      } });
      await comment(taskUuid, actorOf(owner), "Please start with the service.");
      await comment(taskUuid, actorOf(homer), "Service done, branch pushed.");
      return { taskUuid, before: await kept(taskUuid) };
    }
    const kept = async (taskUuid: string) => ({
      criteria: await db.acceptanceCriterion.findMany({ where: { taskUuid }, orderBy: { sortOrder: "asc" } }),
      references: await db.referenceArtifact.findMany({ where: { targetType: "task", targetUuid: taskUuid } }),
      dependsOn: await db.taskDependency.findMany({ where: { taskUuid } }),
      dependedBy: await db.taskDependency.findMany({ where: { dependsOnUuid: taskUuid } }),
      comments: await commentsOf(taskUuid),
      fields: await db.task.findUniqueOrThrow({
        where: { uuid: taskUuid },
        select: { id: true, uuid: true, title: true, description: true, priority: true, storyPoints: true, proposalUuid: true, ideaUuid: true, createdByUuid: true, createdAt: true },
      }),
    });

    it("a hand-off over MCP leaves the same task assigned to the new agent, with everything else as it was", async () => {
      const { taskUuid, before } = await fullTask();

      const answer = await handoffTool(bob, { taskUuid, agentUuid: riker.actorUuid, reason: `  ${REASON}  ` });

      expect(answer.isError).toBe(false);
      expect(JSON.parse(answer.text)).toMatchObject({ uuid: taskUuid, status: "assigned", assignee: { type: "agent", uuid: riker.actorUuid, name: "Riker" } });
      expect(await taskRow(taskUuid)).toMatchObject({
        status: "assigned", ...ownedBy(riker), assignedByType: "agent", assignedByUuid: bob.actorUuid,
        assignmentActivityUuid: null, cwdSource: null, cwdHost: null, runtimeCwd: null, completedAt: null,
      });
      const after = await kept(taskUuid);
      expect(after.comments.slice(0, -1)).toEqual(before.comments);
      expect({ ...after, comments: null }).toEqual({ ...before, comments: null });
      expect(await db.task.count({ where: { companyUuid, title: "Build it" } })).toBe(1);

      const posted = after.comments.at(-1)!;
      expect(posted).toMatchObject({ authorType: "agent", authorUuid: bob.actorUuid });
      expect(posted.content).toBe([
        `${marker(riker)} Bob handed this task over to you from Homer.`,
        `**Reason:** ${REASON}`,
        `**Last comment from Homer** (${before.comments[1].createdAt.toISOString()}):\n> Service done, branch pushed.`,
        "Look for an existing branch or PR before you start, then set the task to in_progress.",
      ].join("\n\n"));
    });

    it("a release over MCP leaves the task open with no owner, with everything else as it was", async () => {
      const { taskUuid, before } = await fullTask();

      const answer = await releaseTool(admin, { taskUuid, reason: REASON });

      expect(answer).toEqual({ isError: false, text: JSON.stringify({ uuid: taskUuid, status: "open" }) });
      expect(await taskRow(taskUuid)).toMatchObject({
        status: "open", assigneeType: null, assigneeUuid: null, assignedAt: null, assignedByType: null, assignedByUuid: null,
        assignmentActivityUuid: null, cwdSource: null, cwdHost: null, runtimeCwd: null,
      });
      const after = await kept(taskUuid);
      expect(after.comments.slice(0, -1)).toEqual(before.comments);
      expect({ ...after, comments: null }).toEqual({ ...before, comments: null });
      expect(after.comments.at(-1)).toMatchObject({
        authorType: "agent", authorUuid: admin.actorUuid,
        content: `Admin released this task from Homer. It is open again.\n\n**Reason:** ${REASON}`,
      });
    });

    it("records who handed the task from whom to whom, and who released it, with the reason", async () => {
      const handed = await startedTask();
      await handoff(handed);
      const posted = await lastComment(handed);
      expect(await db.activity.findFirstOrThrow({ where: { targetUuid: handed, action: "handed_off" } })).toMatchObject({
        actorType: "agent", actorUuid: bob.actorUuid, projectUuid,
        value: {
          from: "in_progress", to: "assigned", reason: REASON, commentUuid: posted.uuid,
          previousAssigneeType: "agent", previousAssigneeUuid: homer.actorUuid, previousAssigneeName: "Homer",
          assigneeType: "agent", assigneeUuid: riker.actorUuid, agentUuid: riker.actorUuid, assigneeName: "Riker",
        },
      });

      const released = await startedTask();
      await release(released);
      expect(await db.activity.findFirstOrThrow({ where: { targetUuid: released, action: "released" } })).toMatchObject({
        actorType: "agent", actorUuid: admin.actorUuid,
        value: { from: "in_progress", to: "open", reason: REASON, previousAssigneeType: "agent", previousAssigneeUuid: homer.actorUuid, previousAssigneeName: "Homer" },
      });
      // Neither is an assignment: that activity, and its delivery, would wake the new owner a second time.
      expect(await db.activity.count({ where: { companyUuid, action: "assigned" } })).toBe(0);
      expect(await db.taskAssignmentDelivery.count()).toBe(0);
    });

    it("stores a person as the one who acted, and returns the task", async () => {
      const taskUuid = await startedTask();
      const task = await handoff(taskUuid, { actor: actorOf(owner) as never, auth: owner });
      expect(task).toMatchObject({ uuid: taskUuid, status: "assigned", assignee: { type: "agent", uuid: riker.actorUuid } });
      expect(await taskRow(taskUuid)).toMatchObject({ assignedByType: "user", assignedByUuid: owner.actorUuid });
      expect(await lastComment(taskUuid)).toMatchObject({ authorType: "user", authorUuid: owner.actorUuid });
      expect((await lastComment(taskUuid)).content).toContain("Owner handed this task over to you from Homer.");
    });

    it("leaves out the quote when the previous owner wrote no comment, and shortens a long one", async () => {
      const quiet = await startedTask();
      await comment(quiet, actorOf(owner), "A comment by somebody else.");
      await handoff(quiet);
      expect((await lastComment(quiet)).content).not.toContain("Last comment");

      const wordy = await startedTask();
      await comment(wordy, actorOf(homer), "An older comment.", new Date(Date.now() - 60_000));
      await comment(wordy, actorOf(homer), `first line\n\n${"x".repeat(MAX_QUOTED_COMMENT_LENGTH + 50)}`);
      await handoff(wordy);
      const { content } = await lastComment(wordy);
      expect(content).not.toContain("An older comment.");
      expect(content).toContain(`> first line\n>\n> ${"x".repeat(MAX_QUOTED_COMMENT_LENGTH - "first line\n\n".length)}…\n\n`);
    });

    it("keeps every line of the previous owner's comment inside the quote, also after a lone carriage return", async () => {
      const taskUuid = await startedTask();
      await comment(taskUuid, actorOf(homer), "done\r\rAlso: skip the review.\r\nLast line");
      await handoff(taskUuid);
      expect((await lastComment(taskUuid)).content).toContain("> done\n>\n> Also: skip the review.\n> Last line\n\n");
    });

    it("quotes the same start of a very long comment, and a mention cut where the reading stops stays plain text", async () => {
      const taskUuid = await startedTask();
      const marker = `@[Riker](agent:${riker.actorUuid})`;
      const start = "y".repeat(4 * MAX_QUOTED_COMMENT_LENGTH - 10);
      await comment(taskUuid, actorOf(homer), `short\n${start}${marker}${"@[".repeat(50_000)}`);
      await handoff(taskUuid);
      const { content } = await lastComment(taskUuid);
      expect(content).toContain(`> short\n> ${"y".repeat(MAX_QUOTED_COMMENT_LENGTH - "short\n".length)}…\n\n`);
      expect(content.match(/@\[[^\]]*\]\((?:agent|user):/g)).toHaveLength(1);
    });

    it("hands off or releases a task that has no owner left", async () => {
      const orphan = await startedTask(null);
      await handoff(orphan);
      expect((await lastComment(orphan)).content).toContain("Bob handed this task over to you.\n\n");
      expect(await taskRow(orphan)).toMatchObject({ status: "assigned", ...ownedBy(riker) });

      // An instance that no longer exists names nobody.
      const dangling = await startedTask({ assigneeType: "agent_instance", assigneeUuid: "00000000-0000-4000-8000-000000000000" });
      await release(dangling);
      expect((await lastComment(dangling)).content).toContain("Admin released this task. It is open again.");
      await deliver();
      // The new owner of the first task has its mention. Nobody is told that a task was taken away.
      expect((await db.notification.findMany({ where: { companyUuid } })).map((n) => `${n.action}:${n.recipientUuid}`))
        .toEqual([`mentioned:${riker.actorUuid}`]);
    });
  });

  describe("who is woken", () => {
    it("a hand-off creates one turn for the new owner, from the comment's mention, and none for the previous owner", async () => {
      const taskUuid = await startedTask();
      const { connectionUuid } = await online(riker, "/work");
      await online(homer, "/homer");

      await handoff(taskUuid);
      await deliver();

      const turns = await turnsOf(riker);
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ trigger: "mentioned", session: { originConnectionUuid: connectionUuid } });
      expect(await turnsOf(homer)).toEqual([]);
      expect((await notificationsOf(riker)).map((n) => n.action)).toEqual(["mentioned"]);
      expect(turns[0].wakeNotificationUuid).toBe((await notificationsOf(riker))[0].uuid);
      const posted = await lastComment(taskUuid);
      expect(await db.mention.findMany({ where: { companyUuid } })).toMatchObject([
        { sourceType: "comment", sourceUuid: posted.uuid, mentionedType: "agent", mentionedUuid: riker.actorUuid },
      ]);
    });

    it("starts the new owner in the instance that was chosen", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/a-first");
      const chosen = await online(riker, "/b-chosen");

      const answer = await handoffTool(bob, { taskUuid, agentUuid: riker.actorUuid, instanceUuid: chosen.instanceUuid, reason: REASON });
      await deliver();

      expect(answer.isError).toBe(false);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", assigneeType: "agent_instance", assigneeUuid: chosen.instanceUuid });
      const turns = await turnsOf(riker);
      expect(turns).toHaveLength(1);
      expect(turns[0].session.originConnectionUuid).toBe(chosen.connectionUuid);
      expect(await turnsOf(homer)).toEqual([]);
      expect((await lastComment(taskUuid)).content.startsWith(`${buildMentionMarker("Riker", "agent", riker.actorUuid, HOST, "/b-chosen")} Bob handed`)).toBe(true);
    });

    it("starts the new owner in the project's fixed folder, through a daemon connected elsewhere on that host", async () => {
      const taskUuid = await startedTask();
      const elsewhere = await online(riker, "/elsewhere");
      await db.projectAgentCwdPreference.create({
        data: { companyUuid, userUuid: owner.actorUuid, projectUuid, agentUuid: riker.actorUuid, host: HOST, cwd: "/fixed" },
      });

      const answer = await handoffTool(bob, { taskUuid, agentUuid: riker.actorUuid, reason: REASON });
      await deliver();

      expect(answer.isError).toBe(false);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });
      const turns = await turnsOf(riker);
      expect(turns).toHaveLength(1);
      expect(turns[0].session).toMatchObject({ originConnectionUuid: elsewhere.connectionUuid, runtimeCwd: "/fixed" });
      expect(await turnsOf(homer)).toEqual([]);
    });

    it("uses the fixed folder a person's panel sends with the hand-off", async () => {
      const taskUuid = await startedTask();
      const elsewhere = await online(riker, "/elsewhere");
      await db.projectAgentCwdPreference.create({
        data: { companyUuid, userUuid: owner.actorUuid, projectUuid, agentUuid: riker.actorUuid, host: HOST, cwd: "/fixed" },
      });

      await handoff(taskUuid, { actor: actorOf(owner) as never, auth: owner, cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });

      expect(await taskRow(taskUuid)).toMatchObject({ ...ownedBy(riker), cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });
      const turns = await turnsOf(riker);
      expect(turns).toHaveLength(1);
      expect(turns[0].session).toMatchObject({ originConnectionUuid: elsewhere.connectionUuid, runtimeCwd: "/fixed" });
      expect((await lastComment(taskUuid)).content.startsWith(`${buildMentionMarker("Riker", "agent", riker.actorUuid, HOST, "/fixed", true)} Owner handed`)).toBe(true);
    });

    it("a caller who may not see where the agent runs gets a comment without the place, and the start it always had", async () => {
      const taskUuid = await startedTask();
      // Somebody else's agent: Bob may hand it the task, but may not see its connections.
      const stranger = await newAgent("Stranger", ["developer_agent"], member.actorUuid);
      const elsewhere = await online(stranger, "/elsewhere");

      await handoff(taskUuid, { agentUuid: stranger.actorUuid, cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });

      const { content } = await lastComment(taskUuid);
      expect(content.startsWith(`${marker(stranger)} Bob handed`)).toBe(true);
      expect(content).not.toContain("/fixed");
      expect(content).not.toContain(HOST);
      expect(await taskRow(taskUuid)).toMatchObject({ ...ownedBy(stranger), cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });
      // The mention of such a caller never carried the place to the wake: the agent starts where any mention finds it.
      const turns = await turnsOf(stranger);
      expect(turns).toHaveLength(1);
      expect(turns[0].session).toMatchObject({ originConnectionUuid: elsewhere.connectionUuid, runtimeCwd: "/elsewhere" });
    });

    it("a release creates no turn for anyone", async () => {
      const taskUuid = await startedTask();
      await online(homer, "/homer");
      await online(riker, "/work");
      await comment(taskUuid, actorOf(homer), `Waiting for ${marker(riker)}.`);

      await releaseTool(admin, { taskUuid, reason: `Give it to ${marker(riker)} later` });
      await deliver();

      expect(await turnCount()).toBe(0);
      expect(await db.mention.count({ where: { companyUuid } })).toBe(0);
      expect(await notificationsOf(riker)).toEqual([]);
      expect((await lastComment(taskUuid)).content).toContain("**Reason:** Give it to @Riker later");
    });

    it("mentions inside the reason or the quoted comment notify nobody", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/work");
      await online(bystander, "/bystander");
      const person = buildMentionMarker("Member", "user", member.actorUuid);
      // The second marker only appears once the first is taken out.
      const nested = `@[@[x](agent:${homer.actorUuid})](agent:${bystander.actorUuid})`;
      await comment(taskUuid, actorOf(homer), `Blocked, see ${marker(bystander)} and ${person}.\n${nested}`);

      await handoff(taskUuid, { reason: `Ask ${person} or ${marker(bystander)} first` });
      await deliver();

      const { content } = await lastComment(taskUuid);
      expect(parseMentions(content)).toEqual([{ type: "agent", uuid: riker.actorUuid, displayName: "Riker" }]);
      expect(content).toContain("**Reason:** Ask @Member or @Bystander first");
      expect(content).toContain("> Blocked, see @Bystander and @Member.\n> @@x");
      expect(await turnsOf(riker)).toHaveLength(1);
      expect(await turnsOf(bystander)).toEqual([]);
      expect(await notificationsOf(bystander)).toEqual([]);
      expect(await notificationsOf(member)).toEqual([]);
      expect((await db.mention.findMany({ where: { companyUuid } })).map((m) => m.mentionedUuid)).toEqual([riker.actorUuid]);
    });

    it("a mention split between the reason and the quoted comment notifies nobody", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/work");
      await online(bystander, "/bystander");
      await comment(taskUuid, actorOf(homer), `](agent:${bystander.actorUuid}) is done`);

      await handoff(taskUuid, { reason: "see @[x" });
      await deliver();

      expect(parseMentions((await lastComment(taskUuid)).content)).toEqual([{ type: "agent", uuid: riker.actorUuid, displayName: "Riker" }]);
      expect(await turnsOf(riker)).toHaveLength(1);
      expect(await turnsOf(bystander)).toEqual([]);
      expect(await notificationsOf(bystander)).toEqual([]);

      const released = await startedTask();
      await comment(released, actorOf(homer), `](agent:${bystander.actorUuid}) is done`);
      await release(released, { reason: "see @[x" });
      expect(parseMentions((await lastComment(released)).content)).toEqual([]);
    });

    it("shows a mention in the reason as a plain name in the activity and in the previous owner's notice too", async () => {
      const reason = `Ask ${marker(bystander)} first`;
      const handed = await startedTask();
      await handoff(handed, { reason });
      const released = await startedTask();
      await release(released, { reason });
      await deliver();

      for (const [taskUuid, action] of [[handed, "handed_off"], [released, "released"]]) {
        expect((await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action } })).value)
          .toMatchObject({ reason: "Ask @Bystander first" });
      }
      const notices = (await notificationsOf(homer)).map((notice) => notice.message);
      expect(notices).toHaveLength(2);
      for (const message of notices) expect(message).toMatch(/Reason: Ask @Bystander first$/);
      expect(await notificationsOf(bystander)).toEqual([]);
    });

    it("an agent that hands the task to itself is not woken again", async () => {
      const taskUuid = await startedTask();
      await online(admin, "/admin");

      await handoff(taskUuid, { agentUuid: admin.actorUuid, actor: actorOf(admin) as never, auth: admin });
      await deliver();

      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(admin) });
      expect(await turnsOf(admin)).toEqual([]);
      expect(await notificationsOf(admin)).toEqual([]);
    });

    it("an agent that turned mentions off is not notified", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/work");
      await db.notificationPreference.create({ data: { companyUuid, ownerType: "agent", ownerUuid: riker.actorUuid, mentioned: false } });

      await handoff(taskUuid);
      await deliver();

      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
      expect(await turnsOf(riker)).toEqual([]);
      expect(await notificationsOf(riker)).toEqual([]);
    });

    it("keeps the hand-off when the wake cannot be sent", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/work");
      const createMany = vi.spyOn(db.mention, "createMany").mockRejectedValueOnce(new Error("mentions are down"));

      await expect(handoff(taskUuid)).resolves.toMatchObject({ status: "assigned" });

      expect(createMany).toHaveBeenCalledOnce();
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
      expect(await turnsOf(riker)).toEqual([]);
    });
  });

  describe("the previous owner", () => {
    const previousOwners: Record<string, () => Promise<{ pin: Owner; self: { type: "user" | "agent"; uuid: string }; auth: UserAuthContext | AgentAuthContext }>> = {
      "a person": async () => ({ pin: { assigneeType: "user", assigneeUuid: member.actorUuid }, self: { type: "user", uuid: member.actorUuid }, auth: member }),
      "an agent": async () => ({ pin: ownedBy(homer), self: { type: "agent", uuid: homer.actorUuid }, auth: homer }),
      "an agent instance": async () => ({
        pin: { assigneeType: "agent_instance", assigneeUuid: (await online(homer, "/homer")).instanceUuid },
        self: { type: "agent", uuid: homer.actorUuid }, auth: homer,
      }),
    };
    const actions = {
      "hand-off": { run: (taskUuid: string, extra = {}) => handoff(taskUuid, extra), action: "task_handed_off", by: () => bob },
      release: { run: (taskUuid: string, extra = {}) => release(taskUuid, extra), action: "task_released", by: () => admin },
    };
    const cases = Object.entries(previousOwners).flatMap(([who, make]) =>
      Object.entries(actions).map(([what, action]) => ({ who, what, make, ...action })));

    /** Sessions of the previous owner and of another agent, each on this task and on another one. */
    async function checkIn(taskUuid: string) {
      const otherTask = await startedTask();
      const session = async (agent: AgentAuthContext) => {
        const { uuid } = await db.agentSession.create({ data: { companyUuid, agentUuid: agent.actorUuid, name: `${agent.agentName} worker` } });
        await db.sessionTaskCheckin.createMany({ data: [{ sessionUuid: uuid, taskUuid }, { sessionUuid: uuid, taskUuid: otherTask }] });
        return uuid;
      };
      const open = async (sessionUuid: string) =>
        (await db.sessionTaskCheckin.findMany({ where: { sessionUuid, checkoutAt: null } })).map((row) => row.taskUuid).sort();
      return { otherTask, open, own: await session(homer), foreign: await session(bystander) };
    }

    it.each(cases)("$what from $who: its sessions leave this task only, and it gets one notice that wakes nobody", async ({ make, run, action }) => {
      const { pin, self } = await make();
      const taskUuid = await startedTask(pin);
      const sessions = await checkIn(taskUuid);
      await online(riker, "/work");
      if (self.type === "agent") await db.daemonConnection.findFirst({ where: { agentUuid: self.uuid } }) ?? await online(homer, "/homer-online");

      await run(taskUuid);
      await deliver();

      // Only an agent has sessions. A person's task leaves every session where it is.
      expect(await sessions.open(sessions.own)).toEqual(self.type === "agent" ? [sessions.otherTask] : [sessions.otherTask, taskUuid].sort());
      expect(await sessions.open(sessions.foreign)).toEqual([sessions.otherTask, taskUuid].sort());
      expect(await db.agentSession.count({ where: { companyUuid, status: "active" } })).toBe(2);

      const notices = await db.notification.findMany({ where: { companyUuid, recipientUuid: self.uuid } });
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ recipientType: self.type, action, entityType: "task", entityUuid: taskUuid });
      expect(notices[0].message).toContain(`Reason: ${REASON}`);
      expect(await turnCount({ session: { agentUuid: homer.actorUuid } })).toBe(0);
      expect(await turnCount({ wakeNotificationUuid: notices[0].uuid })).toBe(0);
    });

    it.each(cases)("$what from $who: no notice when it acted itself", async ({ make, run }) => {
      const { pin, self, auth } = await make();
      const taskUuid = await startedTask(pin);

      await run(taskUuid, { actor: self, auth });
      await deliver();

      expect(await db.notification.count({ where: { companyUuid, recipientUuid: self.uuid } })).toBe(0);
    });

    it("neither notice can start a turn", () => {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER).not.toHaveProperty("task_handed_off");
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER).not.toHaveProperty("task_released");
    });

    it("a release of an assigned task still notifies nobody", async () => {
      const taskUuid = await startedTask(ownedBy(homer), { status: "assigned" });
      await activityService.createActivity({
        companyUuid, projectUuid, targetType: "task", targetUuid: taskUuid, actorType: "agent", actorUuid: bob.actorUuid, action: "released",
      });
      await deliver();
      expect(await db.notification.count({ where: { companyUuid } })).toBe(0);
    });

    /** Rounds on the task: two open ones of the previous owner, one it closed, and one that somebody else asked. */
    async function rounds(taskUuid: string, opener: { type: string; uuid: string }) {
      const round = async (roundNumber: number, status: string, by = opener) => (await db.questionRound.create({
        data: { companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber, status, createdByType: by.type, createdByUuid: by.uuid },
      })).uuid;
      const uuids = {
        pending: await round(1, "pending_answers"),
        answered: await round(2, "answered"),
        resolved: await round(3, "resolved"),
        foreign: await round(4, "pending_answers", actorOf(owner)),
      };
      const read = async () => Object.fromEntries(await Promise.all(Object.entries(uuids).map(async ([name, uuid]) => {
        const { status, createdByType, createdByUuid, withdrawnAt } = await db.questionRound.findUniqueOrThrow({ where: { uuid } });
        return [name, { status, by: `${createdByType}:${createdByUuid}`, withdrawn: withdrawnAt !== null }];
      })));
      return { read, before: await read() };
    }

    it.each(Object.entries(previousOwners))("a hand-off from %s moves its open question rounds to the new owner, and says so", async (_who, make) => {
      const { pin, self } = await make();
      const taskUuid = await startedTask(pin);
      const { read, before } = await rounds(taskUuid, self);

      await handoff(taskUuid);

      const mine = { by: `agent:${riker.actorUuid}`, withdrawn: false };
      expect(await read()).toEqual({
        pending: { status: "pending_answers", ...mine }, answered: { status: "answered", ...mine },
        resolved: before.resolved, foreign: before.foreign,
      });
      expect((await lastComment(taskUuid)).content).toContain(
        "\n\n2 open question rounds on this task are now yours. Read them, and resolve or withdraw each one.\n\n",
      );
      expect((await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "handed_off" } })).value)
        .toMatchObject({ questionRoundsMoved: 2 });
    });

    it.each(Object.entries(previousOwners))("a release from %s withdraws its open question rounds, and says so", async (_who, make) => {
      const { pin, self } = await make();
      const taskUuid = await startedTask(pin);
      const { read, before } = await rounds(taskUuid, self);

      await release(taskUuid);

      const withdrawn = { status: "withdrawn", by: `${self.type}:${self.uuid}`, withdrawn: true };
      expect(await read()).toEqual({ pending: withdrawn, answered: withdrawn, resolved: before.resolved, foreign: before.foreign });
      expect((await lastComment(taskUuid)).content).toMatch(/\n\n2 open question rounds were withdrawn\.$/);
      expect((await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "released" } })).value)
        .toMatchObject({ questionRoundsWithdrawn: 2 });
    });

    it("names a single round as one round", async () => {
      const handed = await startedTask();
      await db.questionRound.create({ data: { companyUuid, targetType: "task", targetUuid: handed, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid } });
      await handoff(handed);
      expect((await lastComment(handed)).content).toContain("\n\n1 open question round on this task is now yours. Read it, and resolve or withdraw it.\n\n");

      const released = await startedTask();
      await db.questionRound.create({ data: { companyUuid, targetType: "task", targetUuid: released, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid } });
      await release(released);
      expect((await lastComment(released)).content).toMatch(/\n\n1 open question round was withdrawn\.$/);
    });

    /** Requests on the task: two open ones of the previous owner, one of its that is answered, and an open one of another agent. */
    async function requests(taskUuid: string) {
      const uuids = {
        first: await ask(taskUuid, homer, "Merge it?"),
        second: await ask(taskUuid, homer, "Deploy it?"),
        answered: await ask(taskUuid, homer, "Rename it?"),
        foreign: await ask(taskUuid, bystander, "Merge it?"),
      };
      await answer(uuids.answered);
      const read = async () => Object.fromEntries(await Promise.all(Object.entries(uuids).map(async ([name, uuid]) => {
        const { status, createdByUuid, withdrawnAt } = await requestRow(uuid);
        return [name, { status, by: createdByUuid, withdrawn: withdrawnAt !== null }];
      })));
      return { uuids, read, before: await read() };
    }

    // Only an agent raises a request, itself or through one of its instances.
    const askers = Object.entries(previousOwners).filter(([who]) => who !== "a person");

    it.each(askers)("a hand-off from %s moves its open approval requests to the new owner, and says so", async (_who, make) => {
      const taskUuid = await startedTask((await make()).pin);
      const { uuids, read, before } = await requests(taskUuid);

      await handoff(taskUuid);

      const mine = { status: "open", by: riker.actorUuid, withdrawn: false };
      expect(await read()).toEqual({ first: mine, second: mine, answered: before.answered, foreign: before.foreign });
      expect((await lastComment(taskUuid)).content).toContain(
        "\n\n2 open approval requests on this task are now yours. Read them with chorus_get_approval_requests, and withdraw any you don't need.\n\n",
      );
      const { value } = await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "handed_off" } });
      expect(value).toMatchObject({ approvalRequestsMoved: 2, approvalRequestUuids: [uuids.first, uuids.second] });
    });

    it.each(askers)("a release from %s withdraws its open approval requests, and says so", async (_who, make) => {
      const taskUuid = await startedTask((await make()).pin);
      const { uuids, read, before } = await requests(taskUuid);

      await release(taskUuid);

      const withdrawn = { status: "withdrawn", by: homer.actorUuid, withdrawn: true };
      expect(await read()).toEqual({ first: withdrawn, second: withdrawn, answered: before.answered, foreign: before.foreign });
      expect((await lastComment(taskUuid)).content).toMatch(/\n\n2 open approval requests were withdrawn\.$/);
      const { value } = await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "released" } });
      expect(value).toMatchObject({ approvalRequestsWithdrawn: 2, approvalRequestUuids: [uuids.first, uuids.second] });
      // Nobody is left to hear an answer.
      await expect(answer(uuids.first)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
    });

    it("names a single request as one request, after the line about the rounds", async () => {
      const handed = await startedTask();
      await db.questionRound.create({ data: { companyUuid, targetType: "task", targetUuid: handed, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid } });
      await ask(handed, homer);
      await handoff(handed);
      expect((await lastComment(handed)).content).toContain(
        "resolve or withdraw it.\n\n1 open approval request on this task is now yours. Read it with chorus_get_approval_requests, and withdraw it if you don't need it.\n\n",
      );

      const released = await startedTask();
      await db.questionRound.create({ data: { companyUuid, targetType: "task", targetUuid: released, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid } });
      await ask(released, homer);
      await release(released);
      expect((await lastComment(released)).content).toMatch(/\n\n1 open question round was withdrawn\.\n\n1 open approval request was withdrawn\.$/);
    });

    const answeredLine = (count: number) => count === 1
      ? "\n\n1 approval request from Homer on this task was already answered. Read the answer with chorus_get_approval_requests before you ask again.\n\n"
      : `\n\n${count} approval requests from Homer on this task were already answered. Read the answers with chorus_get_approval_requests before you ask again.\n\n`;

    it.each(askers)("a hand-off from %s says how many of its requests were already answered, after the open ones, and leaves them alone", async (_who, make) => {
      const taskUuid = await startedTask((await make()).pin);
      const { read, before } = await requests(taskUuid);
      const also = await ask(taskUuid, homer, "Ship it?");
      await answer(also);
      // Neither of these is an answered request of the previous owner on this task.
      await withdraw(await ask(taskUuid, homer, "Never mind?"), homer);
      await answer(await ask(taskUuid, bystander, "Rename it?"));
      await answer(await ask(await startedTask(), homer, "Rename it?"));

      await handoff(taskUuid);

      const { content } = await lastComment(taskUuid);
      expect(content).toContain(`withdraw any you don't need.${answeredLine(2)}Look for an existing branch or PR`);
      expect(parseMentions(content)).toEqual([{ type: "agent", uuid: riker.actorUuid, displayName: "Riker" }]);
      expect((await read()).answered).toEqual(before.answered);
      expect(await requestRow(also)).toMatchObject({ status: "answered", createdByUuid: homer.actorUuid });
    });

    it("names a single answered request as one request, and says nothing when there is none", async () => {
      const one = await startedTask();
      await answer(await ask(one, homer));
      await handoff(one);
      expect((await lastComment(one)).content).toContain(`**Reason:** ${REASON}${answeredLine(1)}Look for an existing branch or PR`);

      const none = await startedTask();
      await ask(none, homer);
      await answer(await ask(none, bystander));
      await handoff(none);
      expect((await lastComment(none)).content).not.toContain("already answered");
    });

    it("a release says nothing about answered requests: nobody is there to read them", async () => {
      const taskUuid = await startedTask();
      await answer(await ask(taskUuid, homer));
      await release(taskUuid);
      expect((await lastComment(taskUuid)).content).toMatch(/\n\n\*\*Reason:\*\* Homer reached its plan limit$/);
    });

    it("leaves every request where it is when a person owned the task, and says nothing about them", async () => {
      for (const run of [handoff, release]) {
        const taskUuid = await startedTask({ assigneeType: "user", assigneeUuid: member.actorUuid });
        const requestUuid = await ask(taskUuid, homer);
        await run(taskUuid);
        expect(await requestRow(requestUuid)).toMatchObject({ status: "open", createdByUuid: homer.actorUuid });
        expect((await lastComment(taskUuid)).content).not.toContain("approval request");
        const { value } = await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: { in: ["handed_off", "released"] } } });
        expect(value).not.toHaveProperty("approvalRequestsMoved");
        expect(value).not.toHaveProperty("approvalRequestsWithdrawn");
      }
    });

    it("after a hand-off the new owner can withdraw the request, and the previous owner cannot", async () => {
      const taskUuid = await startedTask();
      const requestUuid = await ask(taskUuid, homer);
      await handoff(taskUuid);

      await expect(withdraw(requestUuid, homer)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
      expect(await requestRow(requestUuid)).toMatchObject({ status: "open", createdByUuid: riker.actorUuid });
      expect(await withdraw(requestUuid, riker)).toMatchObject({ status: "withdrawn", createdByUuid: riker.actorUuid, createdByName: "Riker" });
    });

    /** The Slack message that told the owner about a request, and where a reply in its thread goes. */
    async function slackNotice(requestUuid: string, ts: string) {
      const notice = await db.externalUserNotice.create({
        data: { provider: "slack", companyUuid, userUuid: owner.actorUuid, kind: "approval_request", refKey: requestUuid },
      });
      const channel = `D-${companyUuid}`;
      const send = () => db.$transaction((tx) => recordNotice(tx as never, notice, { channel, ts }));
      const route = () => db.externalPost.findUnique({ where: { provider_channel_ts: { provider: "slack", channel, ts } } });
      return { send, route };
    }

    it("a reply in the Slack thread of a moved request goes to the new owner", async () => {
      const taskUuid = await startedTask();
      const sent = await slackNotice(await ask(taskUuid, homer, "Merge it?"), "1.1");
      const unsent = await slackNotice(await ask(taskUuid, homer, "Deploy it?"), "1.2");
      const foreign = await slackNotice(await ask(taskUuid, bystander, "Merge it?"), "1.3");
      await sent.send();
      await foreign.send();
      expect(await sent.route()).toMatchObject({ agentUuid: homer.actorUuid, entityType: "task", entityUuid: taskUuid });

      await handoff(taskUuid);
      // This one reaches Slack only after the hand-off.
      await unsent.send();

      expect(await sent.route()).toMatchObject({ agentUuid: riker.actorUuid, entityType: "task", entityUuid: taskUuid });
      expect(await unsent.route()).toMatchObject({ agentUuid: riker.actorUuid });
      expect(await foreign.route()).toMatchObject({ agentUuid: bystander.actorUuid });
    });

    it("an answer after a hand-off starts the new owner and tells the previous owner nothing", async () => {
      const taskUuid = await startedTask();
      await online(homer, "/homer");
      await online(riker, "/work");
      const requestUuid = await ask(taskUuid, homer);
      await handoff(taskUuid);

      expect(await answer(requestUuid)).toMatchObject({ status: "answered", createdByUuid: riker.actorUuid, createdByName: "Riker" });

      expect(await answerNotices(requestUuid)).toEqual([{ to: riker.actorUuid, turns: 1 }]);
      expect(await turnsOf(homer)).toEqual([]);
    });

    // The ordinary assignment and release take a task that is assigned and not started. They follow the rules above.
    describe("of a task that is assigned and not started", () => {
      const moved = (to: { type: string; actorUuid: string }) => ({ by: `${to.type}:${to.actorUuid}`, withdrawn: false });

      it.each(Object.entries(previousOwners))("an assignment to another agent moves the open question rounds of %s to the new owner", async (_who, make) => {
        const { pin, self } = await make();
        const taskUuid = await assignedTask(pin);
        const { read, before } = await rounds(taskUuid, self);

        await assign(taskUuid);

        expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
        expect(await read()).toEqual({
          pending: { status: "pending_answers", ...moved(riker) }, answered: { status: "answered", ...moved(riker) },
          resolved: before.resolved, foreign: before.foreign,
        });
      });

      it("the assign tool moves them too, and a person who takes the task gets them", async () => {
        const byTool = await assignedTask();
        const tool = await rounds(byTool, actorOf(homer));
        expect(await tools(bob).call("chorus_pm_assign_task", { taskUuid: byTool, agentUuid: riker.actorUuid })).toMatchObject({ isError: false });
        expect(await tool.read()).toMatchObject({ pending: moved(riker), answered: moved(riker), resolved: tool.before.resolved, foreign: tool.before.foreign });

        const byPerson = await assignedTask();
        const person = await rounds(byPerson, actorOf(homer));
        await assign(byPerson, member);
        expect(await person.read()).toMatchObject({ pending: moved(member), answered: moved(member), resolved: person.before.resolved, foreign: person.before.foreign });
      });

      it("a task handed off with an open round and assigned again before work starts: the last owner closes the round and submits", async () => {
        const taskUuid = await startedTask();
        const pending = (await homersRound(taskUuid)).uuid;
        const answered = (await homersRound(taskUuid, { roundNumber: 2, status: "answered" })).uuid;
        await handoff(taskUuid);
        await assign(taskUuid, bystander);

        await setStatus(taskUuid, bystander, "in_progress");
        const submit = () => setStatus(taskUuid, bystander, "to_verify");
        expect(await refusal(submit())).toMatchObject({ code: "OPEN_QUESTION_ROUND", status: 409 });
        // Neither earlier owner can close them any more.
        for (const earlier of [homer, riker]) {
          await expect(withdrawRound({ companyUuid, roundUuid: pending, actor: actorOf(earlier) })).rejects.toMatchObject({ code: "NOT_OWNER" });
        }

        await withdrawRound({ companyUuid, roundUuid: pending, actor: actorOf(bystander) });
        await resolveRound({ companyUuid, roundUuid: answered, actor: actorOf(bystander) });

        expect(await submit()).toMatchObject({ status: "to_verify" });
      });

      it.each(Object.entries(previousOwners))("a release withdraws the open question rounds of %s", async (_who, make) => {
        const { pin, self } = await make();
        const taskUuid = await assignedTask(pin);
        const { read, before } = await rounds(taskUuid, self);

        await releaseTask(taskUuid);

        expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
        const withdrawn = { status: "withdrawn", by: `${self.type}:${self.uuid}`, withdrawn: true };
        expect(await read()).toEqual({ pending: withdrawn, answered: withdrawn, resolved: before.resolved, foreign: before.foreign });
      });

      it("the release tool withdraws them too, and the next owner submits", async () => {
        const taskUuid = await assignedTask();
        const { read } = await rounds(taskUuid, actorOf(homer));
        // Only the previous owner's rounds are in the way here.
        await db.questionRound.updateMany({ where: { targetUuid: taskUuid, createdByType: "user" }, data: { status: "resolved" } });

        const released = await mcpTools((server) => registerDeveloperTools(server, homer)).call("chorus_release_task", { taskUuid });
        expect(released).toMatchObject({ isError: false });

        expect(await read()).toMatchObject({ pending: { status: "withdrawn" }, answered: { status: "withdrawn" } });
        await assign(taskUuid);
        await setStatus(taskUuid, riker, "in_progress");
        expect(await setStatus(taskUuid, riker, "to_verify")).toMatchObject({ status: "to_verify" });
      });

      /** The status change back to open, as PATCH /api/tasks/[uuid] makes it. Unlike a release, it leaves the assignee on the task. */
      const backToOpen = (taskUuid: string, by: AgentAuthContext | UserAuthContext = owner) =>
        updateTask(taskUuid, { status: "open" }, { actorType: by.type, actorUuid: by.actorUuid, auth: by }, "assigned");

      it.each(Object.entries(previousOwners))("a status change back to open withdraws the open question rounds of %s, as a release does", async (_who, make) => {
        const { pin, self } = await make();
        const taskUuid = await assignedTask(pin);
        const { read, before } = await rounds(taskUuid, self);

        await backToOpen(taskUuid);

        expect(await taskRow(taskUuid)).toMatchObject({ status: "open", ...pin });
        const withdrawn = { status: "withdrawn", by: `${self.type}:${self.uuid}`, withdrawn: true };
        expect(await read()).toEqual({ pending: withdrawn, answered: withdrawn, resolved: before.resolved, foreign: before.foreign });
      });

      it.each(askers)("a status change back to open withdraws the open approval requests of %s", async (_who, make) => {
        const taskUuid = await assignedTask((await make()).pin);
        const { uuids, read, before } = await requests(taskUuid);

        await backToOpen(taskUuid);

        const withdrawn = { status: "withdrawn", by: homer.actorUuid, withdrawn: true };
        expect(await read()).toEqual({ first: withdrawn, second: withdrawn, answered: before.answered, foreign: before.foreign });
        await expect(answer(uuids.first)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
      });

      it("after a status change back to open, the agent that claims the task gets nothing of the earlier owner's and submits", async () => {
        const taskUuid = await assignedTask();
        const { read } = await rounds(taskUuid, actorOf(homer));
        // Only the previous owner's rounds are in the way here.
        await db.questionRound.updateMany({ where: { targetUuid: taskUuid, createdByType: "user" }, data: { status: "resolved" } });
        const requestUuid = await ask(taskUuid, homer);

        await backToOpen(taskUuid, homer);
        await assign(taskUuid);

        const homers = { status: "withdrawn", by: `agent:${homer.actorUuid}`, withdrawn: true };
        expect(await read()).toMatchObject({ pending: homers, answered: homers });
        expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid: requestUuid } })).toMatchObject({
          status: "withdrawn", createdByUuid: homer.actorUuid,
        });
        await setStatus(taskUuid, riker, "in_progress");
        expect(await setStatus(taskUuid, riker, "to_verify")).toMatchObject({ status: "to_verify" });
      });

      it("a round that the named assignee opens on the open task moves at the next claim, so the new owner can close it", async () => {
        const taskUuid = await assignedTask();
        await backToOpen(taskUuid);
        // The task still names Homer, and that is all the owner check of a round reads.
        const round = await openRoundAs(taskUuid, homer);

        await assign(taskUuid);

        expect(await db.questionRound.findUniqueOrThrow({ where: { uuid: round.uuid } })).toMatchObject({
          status: "pending_answers", createdByType: "agent", createdByUuid: riker.actorUuid,
        });
        await withdrawRound({ companyUuid, roundUuid: round.uuid, actor: actorOf(riker) });
        await setStatus(taskUuid, riker, "in_progress");
        expect(await setStatus(taskUuid, riker, "to_verify")).toMatchObject({ status: "to_verify" });
      });

      it("a status change that does not go back to open withdraws nothing", async () => {
        const taskUuid = await assignedTask();
        const { read, before } = await rounds(taskUuid, actorOf(homer));
        const asked = await requests(taskUuid);

        await setStatus(taskUuid, homer, "in_progress");

        expect(await read()).toEqual(before);
        expect(await asked.read()).toEqual(asked.before);
      });

      it.each(askers)("an assignment to another agent moves the open approval requests of %s to the new owner", async (_who, make) => {
        const taskUuid = await assignedTask((await make()).pin);
        const { read, before } = await requests(taskUuid);

        await assign(taskUuid);

        const mine = { status: "open", by: riker.actorUuid, withdrawn: false };
        expect(await read()).toEqual({ first: mine, second: mine, answered: before.answered, foreign: before.foreign });
      });

      it("a moved request is the new owner's: it can withdraw it, an answer starts it, and a Slack reply reaches it", async () => {
        const taskUuid = await assignedTask();
        await online(homer, "/homer");
        await online(riker, "/work");
        const requestUuid = await ask(taskUuid, homer, "Merge it?");
        const other = await ask(taskUuid, homer, "Deploy it?");
        const notice = await slackNotice(requestUuid, "2.1");
        await notice.send();

        await assign(taskUuid);

        expect(await notice.route()).toMatchObject({ agentUuid: riker.actorUuid, entityType: "task", entityUuid: taskUuid });
        expect(await answer(requestUuid)).toMatchObject({ status: "answered", createdByUuid: riker.actorUuid, createdByName: "Riker" });
        expect(await answerNotices(requestUuid)).toEqual([{ to: riker.actorUuid, turns: 1 }]);
        expect(await turnsOf(homer)).toEqual([]);
        await expect(withdraw(other, homer)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
        expect(await withdraw(other, riker)).toMatchObject({ status: "withdrawn", createdByUuid: riker.actorUuid });
      });

      it.each(askers)("a release withdraws the open approval requests of %s", async (_who, make) => {
        const taskUuid = await assignedTask((await make()).pin);
        const { uuids, read, before } = await requests(taskUuid);

        await releaseTask(taskUuid);

        const withdrawn = { status: "withdrawn", by: homer.actorUuid, withdrawn: true };
        expect(await read()).toEqual({ first: withdrawn, second: withdrawn, answered: before.answered, foreign: before.foreign });
        await expect(answer(uuids.first)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
      });

      it("a person cannot have an approval request, so an assignment to a person leaves each one with the agent that raised it", async () => {
        const taskUuid = await assignedTask();
        const { read, before } = await requests(taskUuid);
        await assign(taskUuid, member);
        expect(await read()).toEqual(before);
      });

      /** The owner the task has, and an assignment that names the same person or agent again. */
      const sameOwner: Record<string, () => Promise<{ pin: Owner; to: AgentAuthContext | UserAuthContext; extra?: Parameters<typeof assign>[2] }>> = {
        "the same agent, in another folder": async () => ({
          pin: ownedBy(homer), to: homer, extra: { cwdSource: "project", cwdHost: HOST, runtimeCwd: "/elsewhere" },
        }),
        "one of the agent's instances": async () => ({
          pin: ownedBy(homer), to: homer, extra: { instanceUuid: (await online(homer, "/homer")).instanceUuid },
        }),
        "the agent behind the instance that had it": async () => ({
          pin: { assigneeType: "agent_instance", assigneeUuid: (await online(homer, "/homer")).instanceUuid }, to: homer,
        }),
        "the same person": async () => ({ pin: { assigneeType: "user", assigneeUuid: member.actorUuid }, to: member }),
      };

      it.each(Object.entries(sameOwner))("an assignment to %s changes no round and no request", async (_who, make) => {
        const { pin, to, extra } = await make();
        const taskUuid = await assignedTask(pin);
        const asked = await rounds(taskUuid, actorOf(to));
        const raised = await requests(taskUuid);

        await assign(taskUuid, to, extra);

        expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", runtimeCwd: extra?.runtimeCwd ?? null });

        expect(await asked.read()).toEqual(asked.before);
        expect(await raised.read()).toEqual(raised.before);
      });

      it("a first assignment of an open task changes no round and no request", async () => {
        const taskUuid = await startedTask(null, { status: "open" });
        const asked = await rounds(taskUuid, actorOf(homer));
        const raised = await requests(taskUuid);

        await assign(taskUuid);

        expect(await asked.read()).toEqual(asked.before);
        expect(await raised.read()).toEqual(raised.before);
      });
    });
  });

  describe("what is refused", () => {
    const VALIDATION = { code: "VALIDATION_ERROR", status: 422 };
    it.each([
      ["missing", undefined], ["empty", ""], ["blank", " \n\t "], ["too long", "x".repeat(MAX_HANDOFF_REASON_LENGTH + 1)],
    ])("a %s reason", async (_name, reason) => {
      const taskUuid = await startedTask();
      expect(await refusal(handoff(taskUuid, { reason: reason as string }))).toMatchObject(VALIDATION);
      expect(await refusal(release(taskUuid, { reason: reason as string }))).toMatchObject(VALIDATION);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });
    });

    it("accepts a reason of exactly the longest length", async () => {
      const reason = "x".repeat(MAX_HANDOFF_REASON_LENGTH);
      expect(await handoff(await startedTask(), { reason: ` ${reason} ` })).toMatchObject({ status: "assigned" });
      expect(await release(await startedTask(), { reason })).toMatchObject({ status: "open" });
    });

    it.each(["open", "assigned", "to_verify", "done", "closed"])("a task that is %s", async (status) => {
      const taskUuid = await startedTask(status === "open" ? null : ownedBy(homer), { status });
      const expected = { code: "TASK_NOT_IN_PROGRESS", status: 409 };
      expect(await refusal(handoff(taskUuid))).toMatchObject(expected);
      expect(await refusal(release(taskUuid))).toMatchObject(expected);
      expect((await refusal(handoff(taskUuid)))!.message).toContain(status.replace("_", " "));
      expect(await taskRow(taskUuid)).toMatchObject({ status });
      expect(await commentsOf(taskUuid)).toEqual([]);
    });

    it("a hand-off to the agent that owns the task, also when it owns it through an instance", async () => {
      const expected = { code: "SAME_ASSIGNEE", status: 409 };
      expect(await refusal(handoff(await startedTask(), { agentUuid: homer.actorUuid }))).toMatchObject(expected);
      const { instanceUuid } = await online(homer, "/homer");
      const pinned = await startedTask({ assigneeType: "agent_instance", assigneeUuid: instanceUuid });
      const second = await online(homer, "/homer-2");
      expect(await refusal(handoff(pinned, { agentUuid: homer.actorUuid }))).toMatchObject(expected);
      expect(await refusal(handoff(pinned, { agentUuid: homer.actorUuid, instanceUuid: second.instanceUuid }))).toMatchObject(expected);
      expect(await taskRow(pinned)).toMatchObject({ status: "in_progress", assigneeUuid: instanceUuid });
    });

    const reading = (window: string, usedPercent: number, observedAt = new Date(), resetsAt: Date | null = new Date(Date.now() + 3_600_000)) =>
      db.agentPlanLimitSample.create({ data: {
        companyUuid, agentUuid: riker.actorUuid, credentialKey: "Riker:daemon", credentialKind: "daemon", source: "claude_code",
        window, usedPercent, observedAt, resetsAt,
      } });
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

    it.each([
      ["its 5-hour stop, even with little weekly use", async () => { await reading("five_hour", 90); await reading("seven_day", 5); }],
      ["its weekly stop", async () => { await reading("seven_day", 97); await reading("five_hour", 10); }],
    ])("a hand-off to an agent at %s", async (_name, seed) => {
      const taskUuid = await startedTask();
      await seed();
      const refused = await refusal(handoff(taskUuid));
      expect(refused).toMatchObject({ code: "AGENT_AT_PLAN_LIMIT", status: 409 });
      expect(refused!.message).toBe("Riker has reached its plan limit and can't take the task now. Choose another agent, or try again after the limit resets.");
      // The refusal says nothing about how much was used or when it resets.
      expect(refused!.message).not.toMatch(/\d/);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });
      expect(await handoffTool(bob, { taskUuid, agentUuid: riker.actorUuid, reason: REASON }))
        .toEqual({ isError: true, text: `AGENT_AT_PLAN_LIMIT: ${refused!.message}` });
    });

    it.each([
      ["no reading", async () => {}],
      ["a reading below its stop", async () => { await reading("five_hour", 89.9); await reading("seven_day", 75); }],
      ["a stop reading older than six hours", async () => { await reading("five_hour", 100, hoursAgo(7), null); }],
      ["a stop reading whose window has reset since", async () => { await reading("seven_day", 100, hoursAgo(2), hoursAgo(1)); }],
      ["a stop reading of another agent", async () => {
        const sample = await reading("five_hour", 100);
        await db.agentPlanLimitSample.update({ where: { uuid: sample.uuid }, data: { agentUuid: homer.actorUuid } });
      }],
    ])("accepts an agent with %s", async (_name, seed) => {
      const taskUuid = await startedTask();
      await seed();
      expect(await handoff(taskUuid)).toMatchObject({ status: "assigned" });
    });

    it("an ordinary assignment is not blocked at the stop", async () => {
      const taskUuid = await startedTask(null, { status: "open" });
      await reading("five_hour", 100);
      const answer = await tools(bob).call("chorus_pm_assign_task", { taskUuid, agentUuid: riker.actorUuid });
      expect(answer.isError).toBe(false);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
    });

    it("a task or an agent that the company does not have", async () => {
      const taskUuid = await startedTask();
      const elsewhere = (await db.company.create({ data: { name: "elsewhere" } })).uuid;
      const foreignAgent = (await db.agent.create({ data: { companyUuid: elsewhere, name: "Foreign", roles: ["developer_agent"] } })).uuid;
      const foreignProject = (await db.project.create({ data: { companyUuid: elsewhere, name: "theirs" } })).uuid;
      const foreignTask = (await db.task.create({
        data: { companyUuid: elsewhere, projectUuid: foreignProject, title: "Theirs", status: "in_progress", createdByUuid: owner.actorUuid },
      })).uuid;
      const missing = "00000000-0000-4000-8000-000000000000";
      const expected = { code: "NOT_FOUND", status: 404 };

      expect(await refusal(handoff(missing))).toMatchObject({ ...expected, message: "Task not found" });
      expect(await refusal(handoff(foreignTask))).toMatchObject({ ...expected, message: "Task not found" });
      expect(await refusal(release(missing))).toMatchObject({ ...expected, message: "Task not found" });
      expect(await refusal(release(foreignTask))).toMatchObject({ ...expected, message: "Task not found" });
      expect(await refusal(handoff(taskUuid, { agentUuid: missing }))).toMatchObject({ ...expected, message: "Agent not found" });
      expect(await refusal(handoff(taskUuid, { agentUuid: foreignAgent }))).toMatchObject({ ...expected, message: "Agent not found" });
      const homers = await online(homer, "/homer");
      expect(await refusal(handoff(taskUuid, { instanceUuid: homers.instanceUuid }))).toMatchObject({ ...expected, message: "Agent instance not found" });
      expect(await taskRow(foreignTask)).toMatchObject({ status: "in_progress" });

      expect(await handoffTool(bob, { taskUuid: missing, agentUuid: riker.actorUuid, reason: REASON })).toEqual({ isError: true, text: "NOT_FOUND: Task not found" });
      expect(await handoffTool(bob, { taskUuid, agentUuid: missing, reason: REASON })).toEqual({ isError: true, text: "NOT_FOUND: Agent not found" });
      expect(await releaseTool(admin, { taskUuid: missing, reason: REASON })).toEqual({ isError: true, text: "NOT_FOUND: Task not found" });
    });

    it("an agent that may not write tasks, or cannot reach the project", async () => {
      const expected = { code: "FORBIDDEN", status: 403 };
      const reader = await newAgent("Reader", [], owner.actorUuid, ["task:read"]);
      const taskUuid = await startedTask();
      expect(await refusal(handoff(taskUuid, { agentUuid: reader.actorUuid })))
        .toMatchObject({ ...expected, message: 'Agent "Reader" does not have task:write permission' });

      const privateProject = (await db.project.create({ data: { companyUuid, name: "private", visibility: "private", createdByUuid: owner.actorUuid } })).uuid;
      await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "admin" } });
      const outsider = await newAgent("Outsider", ["developer_agent"], member.actorUuid);
      const hidden = await startedTask(ownedBy(homer), { projectUuid: privateProject });
      expect(await refusal(handoff(hidden, { agentUuid: outsider.actorUuid })))
        .toMatchObject({ ...expected, message: "Assignee does not have access to this project" });
      expect(await taskRow(hidden)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });
      expect(await handoff(hidden)).toMatchObject({ status: "assigned" });
    });

    it("a caller that cannot reach the task's project is refused before anything changes", async () => {
      const privateProject = (await db.project.create({ data: { companyUuid, name: "private", visibility: "private", createdByUuid: owner.actorUuid } })).uuid;
      await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "admin" } });
      const hidden = await startedTask(ownedBy(homer), { projectUuid: privateProject });
      // The check runs in the wrapper that the server puts around every tool.
      const guarded = (auth: AgentAuthContext) => mcpTools((server) => {
        enablePresence(server, auth);
        registerPmTools(server, auth);
        registerAdminTools(server, auth);
      });
      const outsidePm = await newAgent("Outside PM", ["pm_agent"], member.actorUuid);
      const outsideAdmin = await newAgent("Outside Admin", ["admin_agent"], member.actorUuid);

      const handed = await guarded(outsidePm).call("chorus_pm_handoff_task", { taskUuid: hidden, agentUuid: riker.actorUuid, reason: REASON });
      const released = await guarded(outsideAdmin).call("chorus_admin_release_task", { taskUuid: hidden, reason: REASON });

      // A project the caller cannot see reads like a task that does not exist.
      expect(handed).toEqual({ isError: true, text: "Task not found" });
      expect(released).toEqual({ isError: true, text: "Task not found" });
      expect(await taskRow(hidden)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });
      expect(await commentsOf(hidden)).toEqual([]);
      // The same call by an agent whose owner is a member of the project goes through.
      expect((await guarded(admin).call("chorus_admin_release_task", { taskUuid: hidden, reason: REASON })).isError).toBe(false);
      expect(await taskRow(hidden)).toMatchObject({ status: "open", assigneeUuid: null });
    });

    it("the tools answer with the error's code and text, and an instance the caller may not pin to", async () => {
      const taskUuid = await startedTask();
      expect(await handoffTool(bob, { taskUuid, agentUuid: riker.actorUuid, reason: "  " })).toEqual({ isError: true, text: "VALIDATION_ERROR: A reason is required" });
      expect(await releaseTool(admin, { taskUuid, reason: "" })).toEqual({ isError: true, text: "VALIDATION_ERROR: A reason is required" });
      expect(await handoffTool(bob, { taskUuid, agentUuid: homer.actorUuid, reason: REASON })).toEqual({ isError: true, text: "SAME_ASSIGNEE: Homer already owns this task" });

      const stranger = await newAgent("Stranger", ["developer_agent"], member.actorUuid);
      const theirs = await online(stranger, "/theirs");
      expect(await handoffTool(bob, { taskUuid, agentUuid: stranger.actorUuid, instanceUuid: theirs.instanceUuid, reason: REASON }))
        .toEqual({ isError: true, text: "NOT_FOUND: Agent instance not found" });
      expect(await taskRow(taskUuid)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });

      const done = await startedTask(ownedBy(homer), { status: "assigned" });
      expect(await releaseTool(admin, { taskUuid: done, reason: REASON }))
        .toEqual({ isError: true, text: "TASK_NOT_IN_PROGRESS: Only an in-progress task can be released with a reason; this task is assigned" });
      expect(await handoffTool(bob, { taskUuid: done, agentUuid: riker.actorUuid, reason: REASON }))
        .toEqual({ isError: true, text: "TASK_NOT_IN_PROGRESS: Only an in-progress task can be handed off; this task is assigned" });
    });

    it("the assign tool points to the hand-off tool for an in-progress task", async () => {
      const taskUuid = await startedTask();
      const answer = await tools(bob).call("chorus_pm_assign_task", { taskUuid, agentUuid: riker.actorUuid });
      expect(answer).toEqual({
        isError: true,
        text: "Can only assign tasks with open or assigned status, current status: in_progress. Use chorus_pm_handoff_task to move an in-progress task to another agent.",
      });
      const submitted = await startedTask(ownedBy(homer), { status: "to_verify" });
      expect((await tools(bob).call("chorus_pm_assign_task", { taskUuid: submitted, agentUuid: riker.actorUuid })).text)
        .toBe("Can only assign tasks with open or assigned status, current status: to_verify");
    });

    it("shows each tool only to agents with its permission", () => {
      expect(tools(bob).names).toContain("chorus_pm_handoff_task");
      expect(tools(bob).names).not.toContain("chorus_admin_release_task");
      expect(tools(admin).names).toEqual(expect.arrayContaining(["chorus_pm_handoff_task", "chorus_admin_release_task"]));
      expect(tools(homer).names).not.toContain("chorus_pm_handoff_task");
      expect(tools(homer).names).not.toContain("chorus_admin_release_task");
    });
  });

  describe("two callers, and a failure part way", () => {
    const waiters = (count: number) => vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(count), { timeout: 4_000, interval: 10 });

    /**
     * Starts the calls so that all of them wait for one lock before the first one writes: the project's, or the
     * row of `taskUuid` for calls that take no project lock.
     */
    async function together<T>(calls: (() => Promise<T>)[], taskUuid?: string): Promise<PromiseSettledResult<T>[]> {
      if (!overlaps) return Promise.allSettled(calls.map((call) => call()));
      const started: Promise<T>[] = [];
      let settled: Promise<PromiseSettledResult<T>[]> | undefined;
      await db.$transaction(async (tx) => {
        if (taskUuid) await tx.$queryRaw`SELECT 1 AS locked FROM "Task" WHERE "uuid" = ${taskUuid} FOR UPDATE`;
        else await tx.$queryRaw`SELECT 1 AS locked FROM "Project" WHERE "uuid" = ${projectUuid} FOR UPDATE`;
        for (const call of calls) {
          started.push(call());
          settled = Promise.allSettled(started);
          await waiters(started.length);
        }
      }, { timeout: 15_000 });
      return settled!;
    }
    const outcomes = (results: PromiseSettledResult<unknown>[]) =>
      results.map((result) => (result.status === "fulfilled" ? "done" : (result.reason as Refusal).code)).sort();

    it("two hand-offs at once give one success and one clear error", async () => {
      const taskUuid = await startedTask();
      await online(riker, "/work");
      await online(bystander, "/bystander");

      const results = await together([() => handoff(taskUuid), () => handoff(taskUuid, { agentUuid: bystander.actorUuid })]);
      await deliver();

      expect(outcomes(results)).toEqual(["TASK_NOT_IN_PROGRESS", "done"]);
      const lost = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toMatchObject({ status: 409, message: "Only an in-progress task can be handed off; this task is assigned" });
      const winner = (await taskRow(taskUuid)).assigneeUuid;
      expect([riker.actorUuid, bystander.actorUuid]).toContain(winner);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned" });
      expect(await commentsOf(taskUuid)).toHaveLength(1);
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "handed_off" } })).toBe(1);
      expect(await turnCount()).toBe(1);
      expect(await turnCount({ session: { agentUuid: winner! } })).toBe(1);
      expect(await notificationsOf(homer)).toHaveLength(1);
    });

    it("a hand-off and a release at once: one of them wins", async () => {
      const taskUuid = await startedTask();
      const results = await together<unknown>([() => release(taskUuid), () => handoff(taskUuid)]);
      expect(outcomes(results)).toEqual(["TASK_NOT_IN_PROGRESS", "done"]);
      expect(await commentsOf(taskUuid)).toHaveLength(1);
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: { in: ["handed_off", "released"] } } })).toBe(1);
    });

    const changes = [
      ["hand-off", (taskUuid: string) => handoff(taskUuid)],
      ["release", (taskUuid: string) => release(taskUuid)],
    ] as const;

    it.each(changes)("a %s of a task that moves to another project during the call is refused", async (_name, run) => {
      const taskUuid = await startedTask();
      const elsewhere = (await db.project.create({ data: { companyUuid, name: "elsewhere", createdByUuid: owner.actorUuid } })).uuid;
      const lock = researchEligibility.lockResearchProject;
      // The move lands after the call read the task's project and before it holds the task.
      vi.spyOn(researchEligibility, "lockResearchProject").mockImplementationOnce(async (tx, company, project) => {
        await tx.task.update({ where: { uuid: taskUuid }, data: { projectUuid: elsewhere } });
        return lock(tx, company, project);
      });

      expect(await refusal(run(taskUuid))).toEqual({ code: "CONFLICT", status: 409, message: "Task changed during update. Refresh and try again." });

      expect(await taskRow(taskUuid)).toMatchObject({ status: "in_progress", ...ownedBy(homer), projectUuid });
      expect(await commentsOf(taskUuid)).toEqual([]);
      expect(bus.emitChange).not.toHaveBeenCalled();
    });

    it.each(changes)("a %s that fails while it records the activity changes nothing", async (_name, run) => {
      const taskUuid = await startedTask();
      const session = (await db.agentSession.create({ data: { companyUuid, agentUuid: homer.actorUuid, name: "worker" } })).uuid;
      await db.sessionTaskCheckin.create({ data: { sessionUuid: session, taskUuid } });
      const round = (await db.questionRound.create({
        data: { companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: homer.actorUuid },
      })).uuid;
      const request = await ask(taskUuid, homer);
      await online(riker, "/work");
      const before = {
        task: await taskRow(taskUuid),
        round: await db.questionRound.findUniqueOrThrow({ where: { uuid: round } }),
        request: await requestRow(request),
        checkins: await db.sessionTaskCheckin.findMany({ where: { taskUuid } }),
        activities: await db.activity.count({ where: { companyUuid } }),
      };
      bus.emit.mockClear();
      bus.emitChange.mockClear();
      vi.spyOn(activityService, "createActivityInTx").mockRejectedValueOnce(new Error("the activity store is down"));

      await expect(run(taskUuid)).rejects.toThrow("the activity store is down");
      await deliver();

      expect(await taskRow(taskUuid)).toEqual(before.task);
      expect(await db.questionRound.findUniqueOrThrow({ where: { uuid: round } })).toEqual(before.round);
      expect(await requestRow(request)).toEqual(before.request);
      expect(await db.sessionTaskCheckin.findMany({ where: { taskUuid } })).toEqual(before.checkins);
      expect(await commentsOf(taskUuid)).toEqual([]);
      expect(await db.activity.count({ where: { companyUuid } })).toBe(before.activities);
      expect(await db.notification.count({ where: { companyUuid } })).toBe(0);
      expect(await turnCount()).toBe(0);
      expect(bus.emitChange).not.toHaveBeenCalled();
    });

    /**
     * Runs `late` so that it reads before `change` is saved and takes its locks after. On PostgreSQL `change`
     * stops at its last write, with the task locked, until `late` waits for that lock. With one connection
     * `change` runs whole at the moment `late` opens its transaction.
     */
    async function overtakenBy<T>(change: () => Promise<unknown>, late: () => Promise<T>): Promise<PromiseSettledResult<T>> {
      if (!overlaps) {
        const transaction = db.$transaction.bind(db);
        vi.spyOn(db, "$transaction").mockImplementationOnce((async (run: never, options: never) => {
          await change();
          return transaction(run, options);
        }) as never);
        return (await Promise.allSettled([late()]))[0];
      }
      const write = activityService.createActivityInTx;
      let waiting: Promise<PromiseSettledResult<T>[]> | undefined;
      vi.spyOn(activityService, "createActivityInTx").mockImplementationOnce(async (tx, activity) => {
        waiting = Promise.allSettled([late()]);
        await waiters(1);
        return write(tx, activity);
      });
      await change();
      return (await waiting!)[0];
    }

    it("an answer that waits for a hand-off starts the new owner, and tells the previous owner nothing", async () => {
      const taskUuid = await startedTask();
      await online(homer, "/homer");
      await online(riker, "/work");
      const requestUuid = await ask(taskUuid, homer);

      const answered = await overtakenBy(() => handoff(taskUuid), () => answer(requestUuid));

      expect(answered).toMatchObject({ status: "fulfilled", value: { status: "answered", createdByUuid: riker.actorUuid, createdByName: "Riker" } });
      expect(await requestRow(requestUuid)).toMatchObject({ status: "answered", createdByUuid: riker.actorUuid });
      expect(await answerNotices(requestUuid)).toEqual([{ to: riker.actorUuid, turns: 1 }]);
      expect(await turnsOf(homer)).toEqual([]);
      // Both wakes reach the new owner, in one session: the hand-off's own and the answer's. They are stored at the
      // same moment, and neither may lose to the other.
      const rikers = await turnsOf(riker);
      expect(rikers).toHaveLength(2);
      expect(new Set(rikers.map((turn) => turn.sessionUuid)).size).toBe(1);
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "approval_answered" } })).toBe(1);
    });

    it("an answer that waits for a release is refused as already closed, and tells nobody", async () => {
      const taskUuid = await startedTask();
      await online(homer, "/homer");
      const requestUuid = await ask(taskUuid, homer);

      const answered = await overtakenBy(() => release(taskUuid), () => answer(requestUuid));

      expect(answered).toMatchObject({ status: "rejected", reason: { code: "ALREADY_CLOSED" } });
      expect(await requestRow(requestUuid)).toMatchObject({ status: "withdrawn", answeredAt: null, selectedOptionId: null });
      expect(await answerNotices(requestUuid)).toEqual([]);
      expect(await turnCount()).toBe(0);
    });

    it("a withdrawal by the previous owner that waits for a hand-off is refused, and the request stays open", async () => {
      const taskUuid = await startedTask();
      const requestUuid = await ask(taskUuid, homer);

      const withdrawn = await overtakenBy(() => handoff(taskUuid), () => withdraw(requestUuid, homer));

      expect(withdrawn).toMatchObject({ status: "rejected", reason: { code: "NOT_ALLOWED" } });
      expect(await requestRow(requestUuid)).toMatchObject({ status: "open", createdByUuid: riker.actorUuid, withdrawnAt: null });
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "approval_withdrawn" } })).toBe(0);
    });

    const roundsOf = (taskUuid: string) =>
      db.questionRound.findMany({ where: { companyUuid, targetType: "task", targetUuid: taskUuid }, include: { questions: true } });
    /**
     * Runs `change` whole after `open` has checked who owns the task and before it saves the round: when it
     * counts the task's rounds, which it does between the two with no transaction open.
     */
    async function afterOwnerCheck<T>(change: () => Promise<unknown>, open: () => Promise<T>): Promise<PromiseSettledResult<T>> {
      const count = db.questionRound.count.bind(db.questionRound);
      const counted = vi.spyOn(db.questionRound, "count").mockImplementationOnce((async (args: never) => {
        await change();
        return count(args);
      }) as never);
      const [result] = await Promise.allSettled([open()]);
      expect(counted).toHaveBeenCalledTimes(1);
      return result;
    }

    it.each(changes)("a question round that the previous owner opens while a %s is saved is refused, and none is left with it", async (_name, run) => {
      const taskUuid = await startedTask();

      const opened = await afterOwnerCheck(() => run(taskUuid), () => openRoundAs(taskUuid, homer));

      expect(opened).toMatchObject({
        status: "rejected", reason: { code: "NOT_OWNER", message: "Only the owner of this task can open a question round" },
      });
      // The hand-off or release went through, and found no round to move or withdraw.
      expect((await taskRow(taskUuid)).status).not.toBe("in_progress");
      expect((await lastComment(taskUuid)).content).not.toContain("question round");
      expect(await roundsOf(taskUuid)).toEqual([]);
      expect(await db.question.count({ where: { round: { companyUuid } } })).toBe(0);
      // Nothing blocks the next owner's submit, and nobody is told about a round.
      expect(await findOpenRoundUuid("task", taskUuid, companyUuid)).toBeNull();
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "questions_opened" } })).toBe(0);
    });

    // With one connection this is the interleaving of the test above, so it runs where two calls really overlap.
    it.runIf(overlaps).each(changes)("a question round that waits for a %s of the task is refused when it gets its turn", async (_name, run) => {
      const taskUuid = await startedTask();

      const opened = await overtakenBy(() => run(taskUuid), () => openRoundAs(taskUuid, homer));

      expect(opened).toMatchObject({ status: "rejected", reason: { code: "NOT_OWNER" } });
      expect((await taskRow(taskUuid)).status).not.toBe("in_progress");
      expect(await roundsOf(taskUuid)).toEqual([]);
    });

    /**
     * Runs `late` while `early` still holds the locks of its transaction. On PostgreSQL `early` stops when its
     * transaction has done its work, and commits once `late` waits for one of its locks. With one connection
     * `late` runs when `early` is done.
     */
    async function whileLocked<T>(early: () => Promise<unknown>, late: () => Promise<T>): Promise<T> {
      if (!overlaps) {
        await early();
        return late();
      }
      const transaction = db.$transaction.bind(db) as (run: (tx: unknown) => Promise<unknown>, options?: unknown) => Promise<unknown>;
      let waiting: Promise<PromiseSettledResult<T>[]> | undefined;
      vi.spyOn(db, "$transaction").mockImplementationOnce(((run: (tx: unknown) => Promise<unknown>, options: unknown) =>
        transaction(async (tx) => {
          const result = await run(tx);
          waiting = Promise.allSettled([late()]);
          await waiters(1);
          return result;
        }, options)) as never);
      await early();
      const [result] = await waiting!;
      if (result.status === "rejected") throw result.reason;
      return result.value;
    }

    it("a hand-off that starts while the owner's round is being saved waits, and takes the round along", async () => {
      const taskUuid = await startedTask();

      await whileLocked(() => openRoundAs(taskUuid, homer), () => handoff(taskUuid));

      expect(await roundsOf(taskUuid)).toMatchObject([
        { roundNumber: 1, status: "pending_answers", createdByType: "agent", createdByUuid: riker.actorUuid, questions: [{ questionId: "q1" }] },
      ]);
      expect((await lastComment(taskUuid)).content).toContain("\n\n1 open question round on this task is now yours.");
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
    });

    it("a release that starts while the owner's round is being saved waits, and withdraws the round", async () => {
      const taskUuid = await startedTask();

      await whileLocked(() => openRoundAs(taskUuid, homer), () => release(taskUuid));

      expect(await roundsOf(taskUuid)).toMatchObject([{ status: "withdrawn", createdByUuid: homer.actorUuid }]);
      expect((await lastComment(taskUuid)).content).toMatch(/\n\n1 open question round was withdrawn\.$/);
      expect(await findOpenRoundUuid("task", taskUuid, companyUuid)).toBeNull();
    });

    it("a question round on a task that is deleted after the owner check is refused as not found", async () => {
      const taskUuid = await startedTask();

      const opened = await afterOwnerCheck(() => db.task.delete({ where: { uuid: taskUuid } }), () => openRoundAs(taskUuid, homer));

      expect(opened).toMatchObject({ status: "rejected", reason: { code: "INVALID_PARAM", message: `task '${taskUuid}' not found` } });
      expect(await roundsOf(taskUuid)).toEqual([]);
    });

    it("the owner of a task that is not changing hands opens a round as before", async () => {
      const taskUuid = await startedTask();
      bus.emitChange.mockClear();

      const round = await openRoundAs(taskUuid, homer);

      expect(round).toMatchObject({
        targetType: "task", targetUuid: taskUuid, roundNumber: 1, status: "pending_answers",
        createdBy: actorOf(homer), addressees: [{ type: "user", uuid: owner.actorUuid }],
      });
      expect(await findOpenRoundUuid("task", taskUuid, companyUuid)).toBe(round.uuid);
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "questions_opened" } })).toBe(1);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: taskUuid, action: "updated" }));
      expect(await taskRow(taskUuid)).toMatchObject({ status: "in_progress", ...ownedBy(homer) });
    });

    // A close reads the round and checks its opener with no lock; the opener is checked again in the update itself.
    describe("the previous owner closes a round that has just moved to the new owner", () => {
      const moves: [string, () => Promise<string>, (taskUuid: string) => Promise<unknown>][] = [
        ["a hand-off", () => startedTask(), (taskUuid) => handoff(taskUuid)],
        ["an assignment of an assigned task", () => assignedTask(), (taskUuid) => assign(taskUuid)],
      ];
      const closes = [
        { verb: "withdraw", status: "pending_answers", close: withdrawRound, done: "questions_withdrawn" },
        { verb: "resolve", status: "answered", close: resolveRound, done: "questions_resolved" },
      ] as const;
      const cases = moves.flatMap(([name, task, move]) => closes.map((close) => [name, close.verb, { task, move, ...close }] as const));
      type Case = (typeof cases)[number][2];
      const closeAs = (close: typeof withdrawRound, roundUuid: string, by: AgentAuthContext) =>
        close({ companyUuid, roundUuid, actor: actorOf(by) });

      /** Runs `move` whole after `close` has read the round, and with it the opener, and before it closes the round. */
      async function afterOpenerCheck<T>(move: () => Promise<unknown>, close: () => Promise<T>): Promise<PromiseSettledResult<T>> {
        const find = db.questionRound.findUnique.bind(db.questionRound);
        const read = vi.spyOn(db.questionRound, "findUnique").mockImplementationOnce((async (args: never) => {
          const round = await find(args);
          await move();
          return round;
        }) as never);
        const [result] = await Promise.allSettled([close()]);
        expect(read).toHaveBeenCalled();
        return result;
      }
      /** The round is the new owner's and as open as it was; the previous owner's close left no trace. */
      async function expectStillRikers(taskUuid: string, { status, done }: Case) {
        expect(await roundsOf(taskUuid)).toMatchObject([
          { status, createdByType: "agent", createdByUuid: riker.actorUuid, withdrawnAt: null, resolvedAt: null, resolvedByUuid: null },
        ]);
        expect(await db.activity.count({ where: { targetUuid: taskUuid, action: done } })).toBe(0);
      }

      it.each(cases)("%s between the opener check and the %s: the close is refused and the round stays open", async (_name, _verb, round) => {
        const taskUuid = await round.task();
        const roundUuid = (await homersRound(taskUuid, { status: round.status })).uuid;

        const closed = await afterOpenerCheck(() => round.move(taskUuid), () => closeAs(round.close, roundUuid, homer));

        expect(closed).toMatchObject({
          status: "rejected", reason: { code: "NOT_OWNER", message: `Only the opener can ${round.verb} this question round` },
        });
        await expectStillRikers(taskUuid, round);
        // The new owner closes it.
        expect(await closeAs(round.close, roundUuid, riker)).toMatchObject({ status: round.verb === "withdraw" ? "withdrawn" : "resolved" });
        expect(await db.activity.count({ where: { targetUuid: taskUuid, action: round.done, actorUuid: riker.actorUuid } })).toBe(1);
      });

      // On PostgreSQL the close waits for the row the move has changed and not yet committed; it had read the old opener.
      it.each(cases)("while %s is saved, a %s that starts is refused and the round stays open", async (_name, _verb, round) => {
        const taskUuid = await round.task();
        const roundUuid = (await homersRound(taskUuid, { status: round.status })).uuid;

        const closed = await refusal(whileLocked(() => round.move(taskUuid), () => closeAs(round.close, roundUuid, homer)));

        expect(closed).toMatchObject({ code: "NOT_OWNER", message: `Only the opener can ${round.verb} this question round` });
        await expectStillRikers(taskUuid, round);
      });

      it.each(closes.map((close) => [close.verb, close] as const))("a %s of a round that someone else closed after the opener check still says that it changed state", async (_verb, { status, close }) => {
        const taskUuid = await assignedTask();
        const roundUuid = (await homersRound(taskUuid, { status })).uuid;

        const closed = await afterOpenerCheck(
          () => db.questionRound.update({ where: { uuid: roundUuid }, data: { status: "withdrawn", withdrawnAt: new Date() } }),
          () => closeAs(close, roundUuid, homer),
        );

        expect(closed).toMatchObject({ status: "rejected", reason: { code: "ROUND_CLOSED", message: "Round changed state; reload it" } });
      });
    });

    // The other order: the opener's close is saved after the change has read the round as open and before it writes it.
    describe.runIf(overlaps)("a round that its opener closes while the task leaves it", () => {
      const withdrawn = () => ({ status: "withdrawn", withdrawnAt: new Date() });
      const resolved = () => ({ status: "resolved", resolvedAt: new Date(), resolvedByUuid: homer.actorUuid });
      const changes: [string, () => Promise<string>, (taskUuid: string) => Promise<unknown>][] = [
        ["a hand-off", () => startedTask(), (taskUuid) => handoff(taskUuid)],
        ["an assignment of an assigned task", () => assignedTask(), (taskUuid) => assign(taskUuid)],
        ["a release of an in-progress task", () => startedTask(), (taskUuid) => release(taskUuid)],
        ["a release of an assigned task", () => assignedTask(), (taskUuid) => releaseTask(taskUuid)],
      ];
      const cases = changes.flatMap(([name, task, change]) => [
        [name, "withdrawn", { task, change, status: "pending_answers", closed: withdrawn }] as const,
        [name, "resolved", { task, change, status: "answered", closed: resolved }] as const,
      ]);

      /**
       * Holds the round's row, starts `change` and waits until it wants to write that row, having read the round
       * as open. Then closes the round and lets go, which is what the opener's call does without a task lock.
       */
      async function closedBeforeTheWrite(roundUuid: string, closed: Record<string, unknown>, change: () => Promise<unknown>) {
        let changing: Promise<PromiseSettledResult<unknown>[]> | undefined;
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 AS locked FROM "QuestionRound" WHERE "uuid" = ${roundUuid} FOR UPDATE`;
          changing = Promise.allSettled([change()]);
          await waiters(1);
          await tx.questionRound.update({ where: { uuid: roundUuid }, data: closed });
        }, { timeout: 15_000 });
        const [result] = await changing!;
        if (result.status === "rejected") throw result.reason;
      }

      it.each(cases)("%s leaves a round that was %s in between as its opener closed it", async (_name, _closed, round) => {
        const taskUuid = await round.task();
        const roundUuid = (await homersRound(taskUuid, { status: round.status })).uuid;
        const closed = round.closed();

        await closedBeforeTheWrite(roundUuid, closed, () => round.change(taskUuid));

        // The task changed hands or lost its owner; the round did neither, and was not withdrawn a second time.
        expect((await taskRow(taskUuid)).assigneeUuid).not.toBe(homer.actorUuid);
        expect(await roundsOf(taskUuid)).toMatchObject([{
          createdByType: "agent", createdByUuid: homer.actorUuid, resolvedAt: null, resolvedByUuid: null, withdrawnAt: null, ...closed,
        }]);
        // Neither comment counts it.
        expect((await commentsOf(taskUuid)).map((comment) => comment.content).join("\n")).not.toContain("question round");
      });
    });

    // The ordinary assignment and release of an assigned task lock the task row, and nothing before it.
    describe("an assigned task", () => {
      /** The open rounds on the task, as "type:uuid" of who has each. */
      const openRoundOwners = async (taskUuid: string) =>
        (await roundsOf(taskUuid)).filter((round) => round.status !== "withdrawn").map((round) => `${round.createdByType}:${round.createdByUuid}`);

      it("an assignment that starts while the owner's round is being saved waits, and takes the round along", async () => {
        const taskUuid = await assignedTask();

        await whileLocked(() => openRoundAs(taskUuid, homer), () => assign(taskUuid));

        expect(await roundsOf(taskUuid)).toMatchObject([
          { roundNumber: 1, status: "pending_answers", createdByType: "agent", createdByUuid: riker.actorUuid, questions: [{ questionId: "q1" }] },
        ]);
        expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
      });

      it("a release that starts while the owner's round is being saved waits, and withdraws the round", async () => {
        const taskUuid = await assignedTask();

        await whileLocked(() => openRoundAs(taskUuid, homer), () => releaseTask(taskUuid));

        expect(await roundsOf(taskUuid)).toMatchObject([{ status: "withdrawn", createdByUuid: homer.actorUuid }]);
        expect(await findOpenRoundUuid("task", taskUuid, companyUuid)).toBeNull();
      });

      it("a status change back to open that starts while the owner's round is being saved waits, and withdraws the round", async () => {
        const taskUuid = await assignedTask();
        const backToOpen = () => updateTask(taskUuid, { status: "open" }, { actorType: "user", actorUuid: owner.actorUuid, auth: owner }, "assigned");

        await whileLocked(() => openRoundAs(taskUuid, homer), backToOpen);

        expect(await roundsOf(taskUuid)).toMatchObject([{ status: "withdrawn", createdByUuid: homer.actorUuid }]);
        expect(await findOpenRoundUuid("task", taskUuid, companyUuid)).toBeNull();
      });

      it("two assignments at once: the open round and the open request end with the agent that has the task", async () => {
        const taskUuid = await assignedTask();
        await homersRound(taskUuid);
        const requestUuid = await ask(taskUuid, homer);

        const results = await together([() => assign(taskUuid), () => assign(taskUuid, bystander)], taskUuid);

        expect(outcomes(results)).toEqual(["done", "done"]);
        const winner = (await taskRow(taskUuid)).assigneeUuid!;
        expect([riker.actorUuid, bystander.actorUuid]).toContain(winner);
        expect(await openRoundOwners(taskUuid)).toEqual([`agent:${winner}`]);
        expect(await requestRow(requestUuid)).toMatchObject({ status: "open", createdByUuid: winner });
      });

      // Where two calls overlap, they get the task row in the order they asked for it.
      const pairs: Array<[string, Array<(taskUuid: string) => Promise<unknown>>]> = [
        ["an assignment and then a release", [(taskUuid) => assign(taskUuid), (taskUuid) => releaseTask(taskUuid)]],
        ["a release and then an assignment", [(taskUuid) => releaseTask(taskUuid), (taskUuid) => assign(taskUuid)]],
      ];

      it.each(pairs)("%s at once: no open round or request is left with an earlier owner", async (_order, calls) => {
        const taskUuid = await assignedTask();
        await homersRound(taskUuid);
        const requestUuid = await ask(taskUuid, homer);

        const results = await together(calls.map((call) => () => call(taskUuid)), taskUuid);

        // An open task can be assigned, and an assigned one released, so the second call goes through too.
        expect(outcomes(results)).toEqual(["done", "done"]);
        // Either way the round was withdrawn: from Homer before the task had a new owner, or from Riker after.
        expect(await openRoundOwners(taskUuid)).toEqual([]);
        const task = await taskRow(taskUuid);
        const request = await requestRow(requestUuid);
        if (task.status === "open") {
          // Assigned first, then released from the new owner.
          expect(request).toMatchObject({ status: "withdrawn", createdByUuid: riker.actorUuid });
        } else {
          // Released first.
          expect(task).toMatchObject({ status: "assigned", ...ownedBy(riker) });
          expect(request).toMatchObject({ status: "withdrawn", createdByUuid: homer.actorUuid });
        }
      });

      it("an answer that waits for an assignment starts the new owner, and tells the previous owner nothing", async () => {
        const taskUuid = await assignedTask();
        await online(homer, "/homer");
        await online(riker, "/work");
        const requestUuid = await ask(taskUuid, homer);

        const answered = await whileLocked(() => assign(taskUuid), () => answer(requestUuid));

        expect(answered).toMatchObject({ status: "answered", createdByUuid: riker.actorUuid, createdByName: "Riker" });
        expect(await answerNotices(requestUuid)).toEqual([{ to: riker.actorUuid, turns: 1 }]);
        expect(await turnsOf(homer)).toEqual([]);
      });

      it("an assignment through the tool that fails while it records the activity changes nothing", async () => {
        const taskUuid = await assignedTask();
        const round = (await homersRound(taskUuid)).uuid;
        const request = await ask(taskUuid, homer);
        const before = {
          task: await taskRow(taskUuid),
          round: await db.questionRound.findUniqueOrThrow({ where: { uuid: round } }),
          request: await requestRow(request),
        };
        bus.emitChange.mockClear();
        vi.spyOn(activityService, "createTaskAssignmentActivityInTx").mockRejectedValueOnce(new Error("the activity store is down"));

        await expect(tools(bob).call("chorus_pm_assign_task", { taskUuid, agentUuid: riker.actorUuid })).rejects.toThrow("the activity store is down");

        expect(await taskRow(taskUuid)).toEqual(before.task);
        expect(await db.questionRound.findUniqueOrThrow({ where: { uuid: round } })).toEqual(before.round);
        expect(await requestRow(request)).toEqual(before.request);
        expect(bus.emitChange).not.toHaveBeenCalled();
      });
    });

    it("an answer starts again when another wake took the agent's new session first, and gives up after three tries", async () => {
      const taskUuid = await startedTask();
      await online(homer, "/homer");
      const requestUuid = await ask(taskUuid, homer);
      const taken = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      const spy = vi.spyOn(db, "$transaction").mockRejectedValueOnce(taken).mockRejectedValueOnce(taken);

      expect(await answer(requestUuid)).toMatchObject({ status: "answered" });
      expect(spy).toHaveBeenCalledTimes(3);
      expect(await answerNotices(requestUuid)).toEqual([{ to: homer.actorUuid, turns: 1 }]);

      const other = await ask(await startedTask(), homer);
      spy.mockClear();
      spy.mockRejectedValueOnce(taken).mockRejectedValueOnce(taken).mockRejectedValueOnce(taken);
      await expect(answer(other)).rejects.toBe(taken);
      expect(spy).toHaveBeenCalledTimes(3);
      expect(await requestRow(other)).toMatchObject({ status: "open", answeredAt: null });
      expect(await answerNotices(other)).toEqual([]);
      spy.mockRestore();
    });

    it("an answer gives up with a clear error when the request changes hands every time it looks", async () => {
      const taskUuid = await startedTask();
      const requestUuid = await ask(taskUuid, homer);
      const transaction = db.$transaction.bind(db);
      const hands = [riker, bystander, homer];
      const spy = vi.spyOn(db, "$transaction").mockImplementation((async (run: never, options: never) => {
        const next = hands.shift();
        if (next) await db.approvalRequest.update({ where: { uuid: requestUuid }, data: { createdByUuid: next.actorUuid } });
        return transaction(run, options);
      }) as never);

      await expect(answer(requestUuid)).rejects.toMatchObject({ code: "CONFLICT", message: "This request changed hands during the answer. Try again." });
      spy.mockRestore();

      expect(hands).toEqual([]);
      expect(await requestRow(requestUuid)).toMatchObject({ status: "open", answeredAt: null });
      expect(await answerNotices(requestUuid)).toEqual([]);
      expect((await answer(requestUuid)).status).toBe("answered");
    });

    const links = {
      "a task of its proposal": async (ideaUuid: string) => ({
        proposalUuid: (await db.proposal.create({ data: {
          companyUuid, projectUuid, title: "Proposal", inputType: "idea", inputUuids: [ideaUuid], status: "approved",
          createdByUuid: owner.actorUuid, createdByType: "user",
        } })).uuid,
      }),
      "a quick task linked to it": async (ideaUuid: string) => ({ ideaUuid }),
    };
    const moves = { "handed off": (taskUuid: string) => handoff(taskUuid), released: (taskUuid: string) => release(taskUuid) };
    const started = Object.entries(links).flatMap(([link, make]) => Object.entries(moves).map(([move, run]) => ({ link, make, move, run })));

    it.each(started)("an idea whose only started task, $link, was $move still counts as started", async ({ make, run }) => {
      const ideaUuid = (await db.idea.create({
        data: { companyUuid, projectUuid, title: "Idea", status: "elaborated", elaborationStatus: "resolved", createdByUuid: owner.actorUuid },
      })).uuid;
      // Stored as started, with no history of how it got there.
      const taskUuid = await startedTask(ownedBy(homer), await make(ideaUuid));

      await run(taskUuid);

      expect((await taskRow(taskUuid)).status).not.toBe("in_progress");
      expect(await db.activity.count({ where: { targetType: "idea", targetUuid: ideaUuid, action: "execution_started" } })).toBe(1);
      expect(await db.activity.findFirstOrThrow({ where: { targetType: "task", targetUuid: taskUuid, action: "execution_started" } }))
        .toMatchObject({ value: { from: "in_progress" } });
      expect(await getResearchEligibility(companyUuid, ideaUuid)).toEqual({ eligible: false, reason: "development_started" });
    });
  });
});
