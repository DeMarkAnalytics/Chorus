import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "../../generated/prisma/client";
import { createActivity } from "../activity.service";
import { answerRequest, createRequest, withdrawRequest } from "../approval-request.service";
import { migrationSql } from "../design-plugins/__tests__/design-database-kit";
import { getHumanGates, heldTaskUuids, type HumanGate } from "../human-gates.service";
import { buildPendingItems } from "../pending-actions.service";
import { approveProposal } from "../proposal.service";
import { answerRound, openRound, withdrawRound } from "../question-round.service";
import { handoffTask } from "../task-handoff.service";
import { updateTask } from "../task.service";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (uuid: string) => `control:${uuid}`,
  transcriptEventName: (uuid: string) => `transcript:${uuid}`,
}));

const OPTIONS = [{ id: "a", label: "Option A" }, { id: "b", label: "Option B" }];
const QUESTIONS = [{ id: "scope", text: "Which scope?", category: "scope" as const, options: OPTIONS }];
const SINCE = new Date("2026-12-26T12:00:00Z");
const LATER = new Date("2026-12-26T13:00:00Z");

const createDb = (pool: pg.Pool) => new PrismaClient({
  adapter: new PrismaPg(pool),
  log: [{ emit: "event", level: "query" }],
});

describe("human gates on an isolated database", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: ReturnType<typeof createDb>;
  let queryCount = 0;

  beforeAll(async () => {
    database = new PGlite();
    for (const { sql } of await migrationSql()) await database.exec(sql);
    directory = await mkdtemp(join(tmpdir(), "human-gates-db-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = createDb(pool);
    db.$on("query", () => { queryCount++; });
    state.db = db;
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function world(visibility = "public") {
    const { uuid: companyUuid } = await db.company.create({ data: { name: "Test company" } });
    const user = (name: string) => db.user.create({ data: { companyUuid, name, oidcSub: randomUUID() } });
    const person = await user("Requester");
    const owner = await user("Agent owner");
    const addProject = (visibility: string) => db.project.create({
      data: { companyUuid, visibility, name: "Project", createdByUuid: person.uuid },
    });
    const { uuid: projectUuid } = await addProject(visibility);
    const createAgent = (name: string, overrides: Partial<Prisma.AgentCreateManyInput> = {}) =>
      db.agent.create({ data: { companyUuid, name, ownerUuid: owner.uuid, roles: [], ...overrides } });
    const agent = await createAgent("Waiting agent");
    const actor = { type: "agent" as const, uuid: agent.uuid };
    const recipient = { type: "user" as const, uuid: person.uuid, name: person.name! };
    const task = (overrides: Partial<Prisma.TaskCreateManyInput> = {}) => db.task.create({
      data: { companyUuid, projectUuid, title: "Task", createdByUuid: person.uuid,
        assigneeType: actor.type, assigneeUuid: actor.uuid, ...overrides },
    });
    const idea = (overrides: Partial<Prisma.IdeaCreateManyInput> = {}) => db.idea.create({
      data: { companyUuid, projectUuid, title: "Idea", createdByUuid: person.uuid, status: "elaborated", elaborationStatus: "resolved",
        assigneeType: actor.type, assigneeUuid: actor.uuid, ...overrides },
    });
    const proposal = (overrides: Partial<Prisma.ProposalCreateManyInput> = {}) => db.proposal.create({
      data: { companyUuid, projectUuid, title: "Proposal", inputType: "idea", inputUuids: [],
        createdByType: actor.type, createdByUuid: actor.uuid, ...overrides },
    });
    const round = (targetType: HumanGate["item"]["type"], targetUuid: string, overrides: Partial<Prisma.QuestionRoundCreateInput> = {}) =>
      db.questionRound.create({ data: {
        companyUuid, targetType, targetUuid, roundNumber: 1, createdByType: actor.type, createdByUuid: actor.uuid,
        addressees: [recipient], createdAt: SINCE, questions: { create: { questionId: "scope", text: "Which scope?", category: "scope", options: OPTIONS } },
        ...overrides,
      } });
    const request = (targetType: HumanGate["item"]["type"], targetUuid: string, overrides: Partial<Prisma.ApprovalRequestCreateManyInput> = {}) =>
      db.approvalRequest.create({ data: {
        companyUuid, targetType, targetUuid, question: "Which option?", options: OPTIONS,
        createdByUuid: actor.uuid, addressees: [recipient], createdAt: LATER, ...overrides,
      } });
    const get = (tasks: { uuid: string; status: string }[] = [], visibleProjects = [projectUuid], projectUuids?: string[]) =>
      getHumanGates(companyUuid, actor.uuid, tasks, { visibleProjects: new Set(visibleProjects), projectUuids });
    return { companyUuid, projectUuid, person, owner, addProject, user, createAgent, actor, recipient, task, idea, proposal, round, request, get };
  }

  it("returns task questions and approval requests by task, then removes them after real answers", async () => {
    const w = await world();
    const t = await w.task({ status: "assigned" });
    const target = { companyUuid: w.companyUuid, targetType: "task" as const, targetUuid: t.uuid };
    const question = await openRound({ ...target, questions: QUESTIONS, addressees: [w.recipient], actor: w.actor });
    const { request } = await createRequest({ ...target, actor: w.actor, question: "Which option?", options: OPTIONS, addressees: [w.recipient] });
    const { byTask, waiting } = await w.get([t]);
    const item = { type: "task", uuid: t.uuid, projectUuid: w.projectUuid, title: t.title };
    expect(waiting).toEqual([]);
    expect(byTask.get(t.uuid)).toEqual(expect.arrayContaining([
      { uuid: question.uuid, kind: "questions", item, since: question.createdAt, waitingFor: [w.recipient], holdsStart: true, questionCount: 1 },
      { uuid: request.uuid, kind: "approval_request", item, since: request.createdAt, waitingFor: [w.recipient], holdsStart: true, questionCount: null },
    ]));
    expect(byTask.get(t.uuid)).toHaveLength(2);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set([t.uuid]));
    expect(await heldTaskUuids(w.companyUuid, [])).toEqual(new Set());

    await answerRound({ ...target, roundUuid: question.uuid, actor: w.recipient, answers: [{ questionId: "scope", selectedOptionId: "a", customText: null }] });
    expect((await w.get([t])).byTask.get(t.uuid)?.map((gate) => gate.kind)).toEqual(["approval_request"]);
    expect(await heldTaskUuids(w.companyUuid, [t.uuid])).toEqual(new Set([t.uuid]));
    await answerRequest({ auth: { type: "user", companyUuid: w.companyUuid, actorUuid: w.person.uuid }, requestUuid: request.uuid, optionId: "b" });
    expect((await w.get([t])).byTask.get(t.uuid) ?? []).toEqual([]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set());
  });

  it.each(["disabled", "lost access"])("names the admins who see an unattended approval in Pending when its recipient is %s", async (reason) => {
    const w = await world("private");
    const task = await w.task({ status: "assigned" });
    const localAdmin = (name: string, status: string) => db.user.create({ data: {
      companyUuid: w.companyUuid, name, oidcSub: randomUUID(), authType: "local", workspaceAdmin: true, status,
    } });
    const [visible, outside, disabledAdmin] = await Promise.all([
      localAdmin("Visible admin", "active"), localAdmin("Outside admin", "active"), localAdmin("Disabled admin", "disabled"),
    ]);
    await db.projectMember.createMany({ data: [visible, disabledAdmin].map(({ uuid }) => ({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: uuid, role: "viewer",
    })) });
    await db.projectMember.createMany({ data: [
      { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.person.uuid, role: "viewer" },
      { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.owner.uuid, role: "admin" },
    ] });
    const deleted = await w.user("Deleted addressee");
    const request = await w.request("task", task.uuid, {
      addressees: [w.recipient, { type: "user", uuid: deleted.uuid }],
    });
    const gate = async () => (await w.get([task])).byTask.get(task.uuid)?.[0];
    const pendingFor = (uuid: string) => buildPendingItems({ type: "user", companyUuid: w.companyUuid, actorUuid: uuid }, {
      types: ["approval_requested"],
    });
    expect(await gate()).toMatchObject({ uuid: request.uuid, waitingFor: [w.recipient] });
    expect(await pendingFor(visible.uuid)).toEqual([]);

    await db.user.update({ where: { uuid: deleted.uuid }, data: { status: "deleted", deletedAt: LATER } });
    if (reason === "disabled") {
      await db.user.update({ where: { uuid: w.person.uuid }, data: { status: "disabled" } });
    } else {
      await db.projectMember.deleteMany({ where: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.person.uuid } });
    }
    expect((await pendingFor(visible.uuid)).map((item) => item.key)).toEqual([`approval_requested:${request.uuid}`]);
    expect(await pendingFor(outside.uuid)).toEqual([]);
    expect(await pendingFor(disabledAdmin.uuid)).toEqual([]);
    expect(await pendingFor(w.person.uuid)).toEqual([]);
    expect(await gate()).toMatchObject({
      uuid: request.uuid, holdsStart: true,
      waitingFor: [{ type: "user", uuid: visible.uuid, name: "Visible admin" }],
    });
  });

  it("reports a document question for another agent and a running task's approval without a start hold", async () => {
    const w = await world();
    const reader = await w.createAgent("Reader");
    const document = await db.document.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Document", type: "prd", createdByUuid: w.actor.uuid,
    } });
    const t = await w.task({ status: "in_progress" });
    const target = { companyUuid: w.companyUuid, targetType: "document" as const, targetUuid: document.uuid };
    const question = await openRound({
      ...target, questions: QUESTIONS, actor: w.actor, addressees: [{ type: "agent", uuid: reader.uuid }],
    });
    const request = await w.request("task", t.uuid, { createdByUuid: reader.uuid });
    const { byTask, waiting } = await w.get([t]);
    expect(waiting).toEqual([{
      uuid: question.uuid, kind: "questions",
      item: { type: "document", uuid: document.uuid, projectUuid: w.projectUuid, title: document.title },
      since: question.createdAt, waitingFor: [{ type: "agent", uuid: reader.uuid, name: reader.name }], holdsStart: false, questionCount: 1,
    }]);
    expect(byTask.get(t.uuid)).toEqual([expect.objectContaining({ uuid: request.uuid, kind: "approval_request", holdsStart: false })]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set());

    await withdrawRound({ companyUuid: w.companyUuid, roundUuid: question.uuid, actor: w.actor });
    expect((await w.get([t])).waiting).toEqual([]);
  });

  it("counts only unanswered questions, including optional questions in a partly answered round", async () => {
    const w = await world();
    const task = await w.task({ status: "assigned" });
    const target = { companyUuid: w.companyUuid, targetType: "task" as const, targetUuid: task.uuid };
    const round = await openRound({
      ...target,
      questions: [...QUESTIONS, { ...QUESTIONS[0], id: "required" }, { ...QUESTIONS[0], id: "optional", required: false }],
      addressees: [w.recipient],
      actor: w.actor,
    });
    await answerRound({
      ...target, roundUuid: round.uuid, actor: w.recipient,
      answers: [{ questionId: "scope", selectedOptionId: "a", customText: null }],
    });
    expect((await w.get([task])).byTask.get(task.uuid)).toEqual([
      expect.objectContaining({ kind: "questions", questionCount: 2 }),
    ]);
  });

  it("uses the latest idea round and the people behind the idea, and drops answered rounds", async () => {
    const w = await world();
    const i = await w.idea({ assignedByType: "user", assignedByUuid: "deleted-user" });
    await w.round("idea", i.uuid);
    const second = await w.round("idea", i.uuid, { roundNumber: 2, addressees: [w.actor], createdAt: LATER });
    expect((await w.get()).waiting).toEqual([{
      uuid: second.uuid, kind: "questions", item: { type: "idea", uuid: i.uuid, projectUuid: w.projectUuid, title: i.title },
      since: LATER.toISOString(), waitingFor: [w.recipient], holdsStart: false, questionCount: 1,
    }]);
    await db.questionRound.update({ where: { uuid: second.uuid }, data: { status: "answered" } });
    expect((await w.get()).waiting).toEqual([]);
  });

  it("shows who can approve proposals built from ideas or documents and uses the submission activity", async () => {
    const w = await world();
    const i = await w.idea();
    const doc = await db.document.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Document", type: "prd", createdByUuid: w.person.uuid,
    } });
    const ideaProposal = await w.proposal({ inputUuids: [i.uuid], status: "pending" });
    const docProposal = await w.proposal({ inputType: "document", inputUuids: [doc.uuid], status: "pending" });
    await db.activity.createMany({ data: [ideaProposal, docProposal].map((proposal, index) => ({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "proposal", targetUuid: proposal.uuid,
      action: "submitted", actorType: w.actor.type, actorUuid: w.actor.uuid, createdAt: index === 0 ? SINCE : LATER,
    })) });
    expect((await w.get()).waiting).toEqual([ideaProposal, docProposal].map((proposal, index) => ({
      uuid: proposal.uuid, kind: "proposal_approval", item: { type: "proposal", uuid: proposal.uuid, projectUuid: w.projectUuid, title: proposal.title },
      since: (index === 0 ? SINCE : LATER).toISOString(), waitingFor: [w.recipient], holdsStart: false, questionCount: null,
    })));
    await approveProposal(ideaProposal.uuid, w.companyUuid, w.person.uuid);
    await approveProposal(docProposal.uuid, w.companyUuid, w.person.uuid);
    expect((await w.get()).waiting).toEqual([]);
  });

  it.each([
    { name: "editor with task permission", role: "editor", permission: true, expected: "reviewer", binding: "proposal" },
    { name: "agent instance with task permission", role: "editor", permission: true, expected: "reviewer", binding: "instance" },
    { name: "editor without task permission", role: "editor", permission: false, expected: "requester", binding: "idea" },
    { name: "private-project viewer", role: "viewer", permission: true, expected: "requester", binding: "idea" },
    { name: "private-project outsider", role: null, permission: true, expected: "requester", binding: "idea" },
    { name: "task's own agent", role: "editor", permission: true, expected: "requester", binding: "self" },
    { name: "unlinked task with a real creator", role: null, permission: true, expected: "requester", binding: "none" },
    { name: "task with no live requester", role: null, permission: true, expected: "owner", binding: "orphan" },
  ])("routes verification for $name", async ({ role, permission, expected, binding }) => {
    const w = await world("private");
    if (binding === "orphan") {
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.owner.uuid, role: "editor" } });
    }
    const { uuid: reviewOwner } = await w.user("Reviewer owner");
    const reviewer = await w.createAgent("Reviewer", { ownerUuid: reviewOwner, permissions: permission ? ["task:admin"] : [] });
    const assignedAgent = binding === "self" ? w.actor.uuid : reviewer.uuid;
    const membershipUser = binding === "self" ? w.owner.uuid : reviewOwner;
    if (role) await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: membershipUser, role } });
    if (binding === "self") await db.agent.update({ where: { uuid: w.actor.uuid }, data: { permissions: ["task:admin"] } });
    const instance = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: assignedAgent, host: "review-host" } });
    const i = await w.idea({
      assigneeType: binding === "instance" ? "agent_instance" : "agent",
      assigneeUuid: binding === "instance" ? instance.uuid : assignedAgent,
    });
    const p = await w.proposal({ status: "approved", inputUuids: [i.uuid] });
    const taskInstance = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: w.actor.uuid, host: "task-host" } });
    const t = await w.task({
      status: "in_progress",
      proposalUuid: binding === "proposal" ? p.uuid : null,
      ideaUuid: ["idea", "instance", "self"].includes(binding) ? i.uuid : null,
      createdByUuid: binding === "orphan" ? w.actor.uuid : w.person.uuid,
      assignedByUuid: binding === "orphan" ? "deleted-user" : null,
      assignedByType: binding === "orphan" ? "user" : null,
      assigneeType: binding === "instance" ? "agent_instance" : "agent",
      assigneeUuid: binding === "instance" ? taskInstance.uuid : w.actor.uuid,
    });
    await updateTask(t.uuid, { status: "to_verify" }, { actorType: w.actor.type, actorUuid: w.actor.uuid });
    const activity = await createActivity({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: t.uuid,
      actorType: w.actor.type, actorUuid: w.actor.uuid, action: "submitted",
    });
    await db.task.update({
      where: { uuid: t.uuid },
      data: { title: "Verification task", updatedAt: new Date(activity.createdAt.getTime() + 60_000) },
    });
    const recipient = expected === "reviewer" ? { type: "agent", uuid: reviewer.uuid, name: reviewer.name }
      : expected === "owner" ? { type: "user", uuid: w.owner.uuid, name: w.owner.name } : w.recipient;
    expect((await w.get()).waiting).toEqual([{
      uuid: t.uuid, kind: "verification", item: { type: "task", uuid: t.uuid, projectUuid: w.projectUuid, title: "Verification task" },
      since: activity.createdAt.toISOString(), waitingFor: [recipient], holdsStart: false, questionCount: null,
    }]);

    await db.acceptanceCriterion.create({
      data: { taskUuid: t.uuid, description: "Deliver the task", required: true, status: "passed" },
    });
    await updateTask(t.uuid, { status: "done" }, { actorType: "user", actorUuid: w.person.uuid });
    expect((await w.get()).waiting).toEqual([]);
  });

  it("falls back to an eligible human when the requester loses edit access, and omits ineligible owners", async () => {
    const w = await world("private");
    const admin = await w.user("Project admin");
    await db.projectMember.createMany({ data: [
      { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: admin.uuid, role: "admin" },
      { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.person.uuid, role: "editor" },
      { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.owner.uuid, role: "editor" },
    ] });
    const t = await w.task({ status: "to_verify" });
    expect((await w.get()).waiting).toMatchObject([{ uuid: t.uuid, waitingFor: [w.recipient] }]);

    await db.projectMember.updateMany({ where: { projectUuid: w.projectUuid, userUuid: w.person.uuid }, data: { role: "viewer" } });
    expect((await w.get()).waiting).toMatchObject([{
      uuid: t.uuid, waitingFor: [{ type: "user", uuid: w.owner.uuid, name: w.owner.name }],
    }]);

    await db.projectMember.deleteMany({ where: { projectUuid: w.projectUuid, userUuid: w.owner.uuid } });
    expect((await w.get()).waiting).toMatchObject([{ uuid: t.uuid, waitingFor: [] }]);
  });

  it("suppresses premature design verification and retains a gate with no recipient for an ownerless agent", async () => {
    const w = await world();
    const p = await w.proposal({ status: "draft" });
    const design = await w.task({ proposalUuid: p.uuid, status: "to_verify", isDesign: true, createdByUuid: w.actor.uuid });
    const orphan = await w.task({ status: "to_verify", createdByUuid: w.actor.uuid, updatedAt: SINCE });
    await db.agent.update({ where: { uuid: w.actor.uuid }, data: { ownerUuid: null } });
    expect((await w.get()).waiting).toEqual([{
      uuid: orphan.uuid, kind: "verification", item: { type: "task", uuid: orphan.uuid, projectUuid: w.projectUuid, title: orphan.title },
      since: SINCE.toISOString(), waitingFor: [], holdsStart: false, questionCount: null,
    }]);
    await db.proposal.update({ where: { uuid: p.uuid }, data: { status: "approved" } });
    expect((await w.get()).waiting.map((gate) => gate.uuid)).toEqual([orphan.uuid, design.uuid]);
  });

  it("excludes the asking agent and the task's agent from a round and from start holds", async () => {
    const w = await world();
    const other = await w.createAgent("Round opener");
    const selfOnly = await w.task({ status: "assigned" });
    const openerOnly = await w.task({ status: "open" });
    const mixed = await w.task({ status: "assigned" });
    const open = { type: "agent", uuid: other.uuid };
    await w.round("task", selfOnly.uuid, { createdByUuid: other.uuid, addressees: [w.actor] });
    await w.round("task", openerOnly.uuid, { createdByUuid: other.uuid, addressees: [open] });
    await w.round("task", mixed.uuid, { createdByUuid: other.uuid, addressees: [w.actor, open, w.recipient] });
    const actual = await w.get([selfOnly, openerOnly, mixed]);
    expect(actual.waiting).toEqual([]);
    expect(actual.byTask.get(selfOnly.uuid) ?? []).toEqual([]);
    expect(actual.byTask.get(openerOnly.uuid) ?? []).toEqual([]);
    expect(actual.byTask.get(mixed.uuid)).toEqual([expect.objectContaining({ waitingFor: [w.recipient], holdsStart: true })]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set([mixed.uuid]));
  });

  it("does not hold a task after opening a self-only round or handing it off", async () => {
    const w = await world();
    const t = await w.task({ status: "assigned" });
    const target = { companyUuid: w.companyUuid, targetType: "task" as const, targetUuid: t.uuid };
    const round = await openRound({ ...target, questions: QUESTIONS, addressees: [w.actor, w.actor], actor: w.actor });

    expect(round.addressees).toEqual([]);
    expect((await w.get([t])).byTask.get(t.uuid) ?? []).toEqual([]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set());

    await updateTask(t.uuid, { status: "in_progress" }, { actorType: "agent", actorUuid: w.actor.uuid });
    const nextAgent = await w.createAgent("New assignee", { permissions: ["task:write"] });
    const handedOff = await handoffTask({
      companyUuid: w.companyUuid, taskUuid: t.uuid, agentUuid: nextAgent.uuid,
      actor: w.actor, reason: "Continue the task",
    });

    const saved = await db.questionRound.findUniqueOrThrow({ where: { uuid: round.uuid } });
    expect(saved).toMatchObject({ status: "pending_answers", createdByUuid: nextAgent.uuid });
    const visibleProjects = new Set([w.projectUuid]);
    const result = await getHumanGates(w.companyUuid, nextAgent.uuid, [handedOff], { visibleProjects });
    expect(result.byTask.get(t.uuid) ?? []).toEqual([]);
    expect(result.waiting).toEqual([]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set());
  });

  it("lets a self-only idea round supersede an earlier external wait", async () => {
    const w = await world();
    const i = await w.idea();
    const target = { companyUuid: w.companyUuid, targetType: "idea" as const, targetUuid: i.uuid };
    const first = await openRound({ ...target, questions: QUESTIONS, addressees: [w.recipient], actor: w.actor });
    expect((await w.get()).waiting.map((gate) => gate.uuid)).toEqual([first.uuid]);

    const selfOnly = await openRound({ ...target, questions: QUESTIONS, addressees: [w.actor], actor: w.actor });
    expect(selfOnly.addressees).toEqual([]);
    expect((await w.get()).waiting).toEqual([]);
  });

  it("keeps the owner fallback for a legacy round with an empty addressee list", async () => {
    const w = await world();
    const t = await w.task({ status: "assigned" });
    const legacy = await w.round("task", t.uuid, { addressees: [] });
    expect((await w.get([t])).byTask.get(t.uuid)).toEqual([
      expect.objectContaining({
        uuid: legacy.uuid,
        waitingFor: [{ type: "user", uuid: w.owner.uuid, name: w.owner.name }],
        holdsStart: true,
      }),
    ]);
  });

  it("falls back to the waiting owner when stored addressees no longer exist", async () => {
    const w = await world();
    const t = await w.task({ status: "assigned" });
    await w.round("task", t.uuid, { addressees: [{ type: "user", uuid: "deleted-user" }, { type: "agent", uuid: "deleted-agent" }] });
    expect((await w.get([t])).byTask.get(t.uuid)).toEqual([expect.objectContaining({
      waitingFor: [{ type: "user", uuid: w.owner.uuid, name: w.owner.name }], holdsStart: true,
    })]);
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set([t.uuid]));
  });

  it("keeps questions and requests on done tasks, approved proposals and delivered ideas, and drops closed, deleted and deploy targets as applicable", async () => {
    const w = await world();
    const delivered = await w.idea();
    const approved = await w.proposal({ status: "approved", inputUuids: [delivered.uuid] });
    const done = await w.task({ status: "done", proposalUuid: approved.uuid });
    const closedTask = await w.task({ status: "closed" });
    const closedIdea = await w.idea({ status: "closed" });
    const closedProposal = await w.proposal({ status: "closed" });
    const deploy = await w.task({ status: "assigned", isDeploy: true });
    const active = [
      ["task", done.uuid], ["idea", delivered.uuid], ["proposal", approved.uuid],
    ] as const;
    const suppressed = [
      ["task", closedTask.uuid], ["idea", closedIdea.uuid], ["proposal", closedProposal.uuid], ["document", "deleted-document"],
    ] as const;
    for (const [type, uuid] of [...active, ...suppressed]) {
      await w.round(type, uuid);
      await w.request(type, uuid);
    }
    await w.request("task", deploy.uuid);
    const result = await w.get([done, closedTask, deploy]);
    const gates = [...result.waiting, ...Array.from(result.byTask.values()).flat()];
    expect(gates).toHaveLength(6);
    for (const [type, uuid] of active) {
      const onItem = gates.filter((gate) => gate.item.type === type && gate.item.uuid === uuid);
      expect(onItem.map((gate) => gate.kind).sort()).toEqual(["approval_request", "questions"]);
      expect(onItem.every((gate) => !gate.holdsStart)).toBe(true);
    }
    expect(await heldTaskUuids(w.companyUuid)).toEqual(new Set());
  });

  it("keeps visible blockers across default projects and counts only visible waits omitted by the default", async () => {
    const w = await world();
    const foreign = await world();
    const project = await w.addProject("public");
    const privateProject = await w.addProject("private");
    const visibleTask = await w.task({ status: "open" });
    const defaultExcludedTask = await w.task({ projectUuid: project.uuid, status: "assigned" });
    const hiddenTask = await w.task({ projectUuid: privateProject.uuid, status: "assigned" });
    const foreignTask = await foreign.task({ status: "assigned" });
    await w.round("task", visibleTask.uuid);
    const otherAgent = await w.createAgent("Other opener");
    await w.round("task", defaultExcludedTask.uuid, { createdByUuid: otherAgent.uuid });
    await w.round("task", hiddenTask.uuid);
    await foreign.round("task", foreignTask.uuid, { createdByUuid: w.actor.uuid });
    await foreign.round("task", visibleTask.uuid, { roundNumber: 2, createdByUuid: w.actor.uuid });
    await foreign.request("task", visibleTask.uuid, { createdByUuid: w.actor.uuid });
    const hiddenIdea = await w.idea({ projectUuid: privateProject.uuid });
    await w.request("idea", hiddenIdea.uuid);
    const excludedIdea = await w.idea({ projectUuid: project.uuid });
    const omitted = await w.request("idea", excludedIdea.uuid);
    const includedIdea = await w.idea();
    const included = await w.request("idea", includedIdea.uuid);
    const visible = [w.projectUuid, project.uuid, foreign.projectUuid];
    const tasks = [visibleTask, defaultExcludedTask, hiddenTask, foreignTask];
    const result = await w.get(tasks, visible, [w.projectUuid]);
    expect([...result.byTask.entries()].filter(([, gates]) => gates.length).map(([uuid]) => uuid).sort())
      .toEqual([visibleTask.uuid, defaultExcludedTask.uuid].sort());
    expect([...result.byTask.values()].flat()).toHaveLength(2);
    expect(result.waiting.map((gate) => gate.uuid)).toEqual([included.uuid]);
    expect(result.waitingLeftOut).toBe(1);
    expect(await heldTaskUuids(w.companyUuid, [hiddenTask.uuid, foreignTask.uuid])).toEqual(new Set([hiddenTask.uuid]));
    await withdrawRequest({ companyUuid: w.companyUuid, actor: w.actor, requestUuid: omitted.uuid });
    expect((await w.get(tasks, visible, [w.projectUuid])).waitingLeftOut).toBe(0);
  });

  it("falls back to the owner when a visible proposal or task refers to an idea moved out of view", async () => {
    const w = await world();
    const hidden = await w.addProject("private");
    const requester = await w.user("Hidden requester");
    const reviewer = await w.createAgent("Hidden reviewer", { permissions: ["task:admin"] });
    const i = await w.idea({ createdByUuid: requester.uuid, assigneeUuid: reviewer.uuid });
    const p = await w.proposal({ inputUuids: [i.uuid], status: "pending", updatedAt: SINCE });
    const t = await w.task({ ideaUuid: i.uuid, status: "to_verify", updatedAt: LATER });

    expect((await w.get()).waiting.map((gate) => gate.waitingFor)).toEqual([
      [{ type: "user", uuid: requester.uuid, name: requester.name }],
      [{ type: "agent", uuid: reviewer.uuid, name: reviewer.name }],
    ]);
    await db.idea.update({ where: { uuid: i.uuid }, data: { projectUuid: hidden.uuid } });

    const owner = { type: "user", uuid: w.owner.uuid, name: w.owner.name };
    expect((await w.get()).waiting).toEqual([
      expect.objectContaining({ uuid: p.uuid, kind: "proposal_approval", waitingFor: [owner] }),
      expect.objectContaining({ uuid: t.uuid, kind: "verification", waitingFor: [owner] }),
    ]);
  });

  it("uses a fixed number of SQL queries for 2 tasks in 1 project and 50 tasks in 10 projects", async () => {
    async function measure(taskCount: number, projectCount: number) {
      const w = await world("private");
      const projects = [w.projectUuid];
      for (let i = 1; i < projectCount; i++) projects.push((await w.addProject("private")).uuid);
      const tasks = [];
      for (let index = 0; index < taskCount; index++) {
        const projectUuid = projects[index % projectCount];
        const reviewOwner = await w.user(`Reviewer owner ${index}`);
        const reviewer = await w.createAgent(`Reviewer ${index}`, { ownerUuid: reviewOwner.uuid, permissions: ["task:admin"] });
        await db.projectMember.create({
          data: { companyUuid: w.companyUuid, projectUuid, userUuid: reviewOwner.uuid, role: "editor" },
        });
        const idea = await w.idea({ projectUuid, assigneeUuid: reviewer.uuid });
        const task = await w.task({ projectUuid, ideaUuid: idea.uuid, status: "to_verify" });
        await w.round("task", task.uuid);
        await w.request("task", task.uuid);
        tasks.push(task);
      }
      const p = await w.proposal({ status: "pending", inputUuids: [tasks[0].ideaUuid!] });
      await db.mention.create({ data: {
        companyUuid: w.companyUuid, sourceType: "task", sourceUuid: tasks[0].uuid, actorType: w.actor.type, actorUuid: w.actor.uuid,
        mentionedType: "user", mentionedUuid: w.owner.uuid,
      } });
      queryCount = 0;
      const result = await w.get(tasks, projects);
      const queries = queryCount;
      expect(result.byTask.size).toBe(taskCount);
      expect(Array.from(result.byTask.values()).flat()).toHaveLength(2 * taskCount + 1);
      expect(result.waiting.filter((gate) => gate.kind === "verification")).toHaveLength(taskCount);
      expect(result.waiting).toContainEqual(expect.objectContaining({ uuid: p.uuid, kind: "proposal_approval" }));
      expect(result.waiting.every((gate) => gate.kind !== "verification" || gate.waitingFor[0]?.type === "agent")).toBe(true);
      const taskUuids = tasks.map((task) => task.uuid);
      await db.task.updateMany({ where: { companyUuid: w.companyUuid, uuid: { in: taskUuids } }, data: { status: "assigned" } });
      queryCount = 0;
      const held = await heldTaskUuids(w.companyUuid, taskUuids);
      const holdQueries = queryCount;
      expect(held).toEqual(new Set(taskUuids));
      return { queries, holdQueries };
    }

    const small = await measure(2, 1);
    const large = await measure(50, 10);
    expect(small.queries).toBeGreaterThan(0);
    expect(small.holdQueries).toBeGreaterThan(0);
    expect(large).toEqual(small);
  }, 30_000);
});
