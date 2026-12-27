// Question-round lifecycle events → notifications → daemon wakes, end to end on an
// isolated PostgreSQL (real activity, listener, notification and turn services).
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import { QUESTION_ANSWER_RECORDED, type Addressee, type QuestionTargetType } from "@/types/question-round";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, activities: [] as unknown[], controls: [] as string[] }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: {
    emit: (name: string, event: unknown) => {
      if (name === "activity") state.activities.push(event);
      if (name.startsWith("control:")) state.controls.push(name);
    },
    emitChange: vi.fn(), on: vi.fn(), off: vi.fn(),
  },
  controlEventName: (uuid: string) => `control:${uuid}`,
  transcriptEventName: (uuid: string) => `transcript:${uuid}`,
}));

type NonIdea = Exclude<QuestionTargetType, "idea">;

// q1 and q3 are required, q2 optional: answering q1 alone is a partial answer.
const QUESTIONS = [
  { id: "q1", text: "Scope?", category: "scope" as const, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
  { id: "q2", text: "Nice?", category: "functional" as const, options: [{ id: "y", label: "Y" }, { id: "n", label: "N" }], required: false },
  { id: "q3", text: "Deadline?", category: "scope" as const, options: [{ id: "s", label: "Soon" }, { id: "l", label: "Later" }] },
];
const answer = (questionId: string, selectedOptionId: string) => [{ questionId, selectedOptionId, customText: null }];

describe("question-round lifecycle notifications and wakes", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let svc: typeof import("../question-round.service");
  let listener: typeof import("../notification-listener");
  let elaboration: typeof import("../elaboration.service");

  let company: string;
  let project: string;
  let owner: string; // human owner of `opener`
  let creator: string; // human who created the Task
  let ideaCreator: string; // human who created the Idea
  let opener: string; // agent: Idea/Task assignee, Proposal/Document creator
  let ideaUuid: string;
  let targets: Record<QuestionTargetType, string>;

  const agent = (uuid: string) => ({ type: "agent", uuid });
  const user = (uuid: string) => ({ type: "user", uuid });

  /** Runs every captured activity through the real listener, in order. */
  const drain = async () => {
    while (state.activities.length) {
      await listener.handleActivity(state.activities.shift() as Parameters<typeof listener.handleActivity>[0]);
    }
  };
  const notified = async (action: string) =>
    (await db.notification.findMany({ where: { companyUuid: company, action } }))
      .map((n) => `${n.recipientType}:${n.recipientUuid}`).sort();
  const turns = () => db.daemonSessionTurn.findMany({ where: { session: { companyUuid: company } }, include: { session: true } });
  const activities = (targetType: string) =>
    db.activity.findMany({ where: { companyUuid: company, targetType, action: { not: QUESTION_ANSWER_RECORDED } }, orderBy: { createdAt: "asc" } });

  const open = async (targetType: QuestionTargetType, actor = agent(opener), addressees?: Addressee[]) => {
    const round = await svc.openRound({
      companyUuid: company, targetType, targetUuid: targets[targetType], questions: QUESTIONS, actor, addressees,
    });
    await drain();
    return round;
  };
  const answerAs = async (targetType: QuestionTargetType, answers: ReturnType<typeof answer>, actor = user(creator)) => {
    const result = await svc.answerRound({ companyUuid: company, targetType, targetUuid: targets[targetType], answers, actor });
    await drain();
    return result;
  };
  const setPref = (ownerType: string, ownerUuid: string, data: Record<string, boolean>) =>
    db.notificationPreference.create({ data: { companyUuid: company, ownerType, ownerUuid, ...data } });

  beforeAll(async () => {
    database = new PGlite();
    for (const migration of (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort()) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }
    directory = await mkdtemp(join(tmpdir(), "chorus-question-lifecycle-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    svc = await import("../question-round.service");
    listener = await import("../notification-listener");
    elaboration = await import("../elaboration.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    state.activities.length = 0;
    state.controls.length = 0;
    company = (await db.company.create({ data: { name: `QL ${Math.random()}` } })).uuid;
    const newUser = async (name: string) =>
      (await db.user.create({ data: { companyUuid: company, oidcSub: `${name}-${Math.random()}`, name } })).uuid;
    owner = await newUser("owner");
    creator = await newUser("creator");
    ideaCreator = await newUser("idea-creator");
    opener = (await db.agent.create({ data: { companyUuid: company, ownerUuid: owner, name: "Opener" } })).uuid;
    project = (await db.project.create({ data: { companyUuid: company, name: "P", visibility: "public" } })).uuid;
    ideaUuid = (await db.idea.create({ data: {
      companyUuid: company, projectUuid: project, title: "Idea", status: "elaborating",
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: ideaCreator,
    } })).uuid;
    const taskUuid = (await db.task.create({ data: {
      companyUuid: company, projectUuid: project, title: "Task", status: "in_progress",
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
    } })).uuid;
    const proposalUuid = (await db.proposal.create({ data: {
      companyUuid: company, projectUuid: project, title: "Proposal", inputType: "idea", inputUuids: [ideaUuid],
      createdByUuid: opener, createdByType: "agent",
    } })).uuid;
    const documentUuid = (await db.document.create({ data: {
      companyUuid: company, projectUuid: project, type: "prd", title: "Doc", proposalUuid, createdByUuid: opener,
    } })).uuid;
    targets = { idea: ideaUuid, task: taskUuid, proposal: proposalUuid, document: documentUuid };
    await db.daemonConnection.create({ data: {
      companyUuid: company, agentUuid: opener, clientType: "claude_code", status: "online", host: "h", cwd: "/w",
    } });
  });

  // AC2 default addressees: Task → creator + opener's owner; Proposal/Document → opener's owner + linked Idea's creator.
  const DEFAULT_RECIPIENTS: Record<NonIdea, () => string[]> = {
    task: () => [`user:${creator}`, `user:${owner}`],
    proposal: () => [`user:${ideaCreator}`, `user:${owner}`],
    document: () => [`user:${ideaCreator}`, `user:${owner}`],
  };

  describe.each(["task", "proposal", "document"] as const)("%s round", (targetType) => {
    it("emits questions_opened with the round UUID and notifies the default addressees, never the opener", async () => {
      const round = await open(targetType);
      const [opened] = await activities(targetType);
      expect(opened).toMatchObject({ action: "questions_opened", targetUuid: targets[targetType], actorUuid: opener });
      expect(opened.value).toMatchObject({ roundUuid: round.uuid, roundNumber: 1, opener: { type: "agent", uuid: opener } });

      expect(await notified("questions_requested")).toEqual(DEFAULT_RECIPIENTS[targetType]().sort());
      const [first] = await db.notification.findMany({ where: { companyUuid: company, action: "questions_requested" } });
      expect(first).toMatchObject({ entityType: targetType, entityUuid: targets[targetType], projectUuid: project });
      expect(first.message).toContain(round.uuid);
      expect(await turns()).toEqual([]);
    });

    it("wakes the opener agent exactly once when the last required question is answered", async () => {
      const round = await open(targetType);

      await answerAs(targetType, answer("q1", "a"));
      expect((await activities(targetType)).map((a) => a.action)).toEqual(["questions_opened"]);
      expect(await notified("questions_answered")).toEqual([]);
      expect(await turns()).toEqual([]);

      await answerAs(targetType, answer("q3", "s"));
      await answerAs(targetType, answer("q2", "y")); // optional, after the round is already answered
      const answered = (await activities(targetType)).filter((a) => a.action === "questions_answered");
      expect(answered).toHaveLength(1);
      expect(answered[0].value).toMatchObject({ roundUuid: round.uuid });
      expect(await notified("questions_answered")).toEqual([`agent:${opener}`]);
      const woken = await turns();
      expect(woken.map((t) => [t.trigger, t.session.agentUuid])).toEqual([["questions_answered", opener]]);
    });

    it("emits questions_resolved and questions_withdrawn without notifying anyone", async () => {
      const resolved = await open(targetType);
      await answerAs(targetType, [...answer("q1", "a"), ...answer("q3", "s")]);
      await svc.resolveRound({ companyUuid: company, roundUuid: resolved.uuid, actor: agent(opener) });
      const withdrawn = await open(targetType);
      await svc.withdrawRound({ companyUuid: company, roundUuid: withdrawn.uuid, actor: agent(opener) });
      await drain();

      const rows = await activities(targetType);
      expect(rows.map((a) => [a.action, (a.value as { roundUuid: string }).roundUuid])).toEqual([
        ["questions_opened", resolved.uuid],
        ["questions_answered", resolved.uuid],
        ["questions_resolved", resolved.uuid],
        ["questions_opened", withdrawn.uuid],
        ["questions_withdrawn", withdrawn.uuid],
      ]);
      const actions = (await db.notification.findMany({ where: { companyUuid: company } })).map((n) => n.action);
      expect(new Set(actions)).toEqual(new Set(["questions_requested", "questions_answered"]));
    });
  });

  it("collapses duplicate explicit addressees and drops the opener", async () => {
    await open("task", agent(opener), [
      { type: "user", uuid: creator }, { type: "user", uuid: creator }, { type: "agent", uuid: opener }, { type: "user", uuid: owner },
    ]);
    expect(await notified("questions_requested")).toEqual([`user:${creator}`, `user:${owner}`].sort());
    expect(await db.notification.count({ where: { companyUuid: company } })).toBe(2);
  });

  it("collapses a default addressee who fills two roles into one notification", async () => {
    await db.idea.update({ where: { uuid: ideaUuid }, data: { createdByUuid: owner } });
    await open("proposal");
    expect(await notified("questions_requested")).toEqual([`user:${owner}`]);
  });

  it("honors the questionsRequested preference", async () => {
    await setPref("user", creator, { questionsRequested: false });
    await open("task");
    expect(await notified("questions_requested")).toEqual([`user:${owner}`]);
  });

  it("wakes the opener agent even when its questionsAnswered preference is off", async () => {
    await setPref("agent", opener, { questionsAnswered: false });
    await open("task");
    await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")]);
    expect(await notified("questions_answered")).toEqual([`agent:${opener}`]);
    expect((await turns()).map((t) => t.trigger)).toEqual(["questions_answered"]);
  });

  it("wakes the opener agent when another instance of the same agent answers the last required question", async () => {
    await open("task");
    await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")], agent(opener));
    expect(await notified("questions_answered")).toEqual([`agent:${opener}`]);
    expect((await turns()).map((t) => [t.trigger, t.session.agentUuid])).toEqual([["questions_answered", opener]]);
  });

  it("does not notify a human opener who answers their own round", async () => {
    await open("task", user(owner), [{ type: "user", uuid: creator }]);
    await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")], user(owner));
    expect(await notified("questions_answered")).toEqual([]);
    expect(await turns()).toEqual([]);
  });

  it("delivers the wake to one connection when the opener is online in two places", async () => {
    await db.daemonConnection.create({ data: {
      companyUuid: company, agentUuid: opener, clientType: "claude_code", status: "online", host: "h2", cwd: "/w2",
    } });
    await open("task");
    await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")]);
    expect((await turns()).map((t) => t.trigger)).toEqual(["questions_answered"]);
    expect(state.controls).toHaveLength(1);
  });

  it("wakes the opener, not the task's new assignee, when the task was reassigned after opening", async () => {
    const assigneeB = (await db.agent.create({ data: { companyUuid: company, ownerUuid: owner, name: "B" } })).uuid;
    const instanceB = (await db.agentInstance.create({ data: { companyUuid: company, agentUuid: assigneeB, host: "hb", cwd: "/wb" } })).uuid;
    await db.daemonConnection.create({ data: {
      companyUuid: company, agentUuid: assigneeB, clientType: "claude_code", status: "online", host: "hb", cwd: "/wb",
    } });
    const openerConnection = await db.daemonConnection.findFirstOrThrow({ where: { companyUuid: company, agentUuid: opener } });

    // Only the assignee can open a Task round, so B takes the task after the opener opened it.
    await open("task");
    await db.task.update({ where: { uuid: targets.task }, data: { assigneeType: "agent_instance", assigneeUuid: instanceB } });
    await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")]);

    expect(await notified("questions_answered")).toEqual([`agent:${opener}`]);
    const woken = await turns();
    expect(woken.map((t) => [t.trigger, t.session.agentUuid, t.wakeTargetConnectionUuid ?? t.session.originConnectionUuid]))
      .toEqual([["questions_answered", opener, openerConnection.uuid]]);
    expect(state.controls).toEqual([`control:${openerConnection.uuid}`]);
  });

  describe("human opener", () => {
    it("notifies the opener once when answered and wakes no agent; partial answers send nothing", async () => {
      await open("task", user(owner), [{ type: "user", uuid: creator }]);
      await answerAs("task", answer("q1", "a"));
      expect(await notified("questions_answered")).toEqual([]);
      await answerAs("task", answer("q3", "s"));
      await answerAs("task", answer("q2", "n"));
      expect(await notified("questions_answered")).toEqual([`user:${owner}`]);
      expect(await turns()).toEqual([]);
    });

    it("honors the opener's questionsAnswered preference", async () => {
      await setPref("user", owner, { questionsAnswered: false });
      await open("task", user(owner), [{ type: "user", uuid: creator }]);
      await answerAs("task", [...answer("q1", "a"), ...answer("q3", "s")]);
      expect(await notified("questions_answered")).toEqual([]);
      expect(await turns()).toEqual([]);
    });
  });

  describe("Idea rounds keep their elaboration events (AC4)", () => {
    it("emit elaboration_* only, notify as before and wake the assignee with elaboration then elaboration_verified", async () => {
      await open("idea");
      expect(await notified("elaboration_requested")).toEqual([`user:${ideaCreator}`, `user:${owner}`].sort());

      await answerAs("idea", [...answer("q1", "a"), ...answer("q3", "s")], user(ideaCreator));
      expect(await notified("elaboration_answered")).toEqual([`agent:${opener}`]);
      expect((await turns()).map((t) => t.trigger)).toEqual(["elaboration"]);

      await elaboration.verifyElaboration({ companyUuid: company, ideaUuid, actorUuid: ideaCreator, actorType: "user" });
      await drain();
      expect(await notified("elaboration_verified")).toEqual([`agent:${opener}`]);
      expect((await turns()).map((t) => t.trigger).sort()).toEqual(["elaboration", "elaboration_verified"]);

      const actions = (await activities("idea")).map((a) => a.action);
      expect(actions).toEqual(["elaboration_started", "elaboration_answered", "elaboration_verified"]);
      expect(await db.notification.count({ where: { companyUuid: company, action: { startsWith: "questions_" } } })).toBe(0);
    });

    it("emit no questions_withdrawn when an Idea round is withdrawn", async () => {
      const round = await open("idea");
      await svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agent(opener) });
      await drain();
      expect((await activities("idea")).map((a) => a.action).some((a) => a.startsWith("questions_"))).toBe(false);
    });
  });
});
