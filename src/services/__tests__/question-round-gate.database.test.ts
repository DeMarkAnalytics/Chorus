import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn() }, controlEventName: (uuid: string) => `control:${uuid}`, transcriptEventName: (uuid: string) => `transcript:${uuid}` }));

const QUESTIONS = [{ id: "q1", text: "Scope?", category: "scope" as const, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }];
const ANSWER = [{ questionId: "q1", selectedOptionId: "a", customText: null }];

describe("open question rounds gate Task to_verify and Proposal submit", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let rounds: typeof import("../question-round.service");
  let tasks: typeof import("../task.service");
  let proposals: typeof import("../proposal.service");

  let company: string;
  let creator: string;
  let opener: string;
  let ideaUuid: string;
  let taskUuid: string;
  let proposalUuid: string;
  let documentUuid: string;
  let project: string;
  const agent = () => ({ type: "agent", uuid: opener });
  const user = () => ({ type: "user", uuid: creator });
  const actorContext = () => ({ actorType: "agent", actorUuid: opener });

  beforeAll(async () => {
    database = new PGlite();
    for (const migration of (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort()) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }
    directory = await mkdtemp(join(tmpdir(), "chorus-question-gate-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    rounds = await import("../question-round.service");
    tasks = await import("../task.service");
    proposals = await import("../proposal.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    company = (await db.company.create({ data: { name: `Gate ${Math.random()}` } })).uuid;
    const owner = (await db.user.create({ data: { companyUuid: company, oidcSub: `owner-${Math.random()}` } })).uuid;
    creator = (await db.user.create({ data: { companyUuid: company, oidcSub: `creator-${Math.random()}` } })).uuid;
    opener = (await db.agent.create({ data: { companyUuid: company, ownerUuid: owner, name: "Opener" } })).uuid;
    project = (await db.project.create({ data: { companyUuid: company, name: "P" } })).uuid;
    ideaUuid = (await db.idea.create({ data: {
      companyUuid: company, projectUuid: project, title: "Idea", status: "elaborating", elaborationStatus: "resolved",
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
    } })).uuid;
    taskUuid = (await db.task.create({ data: {
      companyUuid: company, projectUuid: project, title: "Task", status: "in_progress", ideaUuid,
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
    } })).uuid;
    proposalUuid = (await db.proposal.create({ data: {
      companyUuid: company, projectUuid: project, title: "Proposal", inputType: "idea", inputUuids: [ideaUuid],
      createdByUuid: opener, createdByType: "agent",
      documentDrafts: [{ uuid: "d1", type: "prd", title: "PRD", content: "x".repeat(120) }],
      taskDrafts: [{ uuid: "t1", title: "Build it", acceptanceCriteriaItems: [{ description: "Works" }] }],
    } })).uuid;
    documentUuid = (await db.document.create({ data: {
      companyUuid: company, projectUuid: project, type: "prd", title: "Doc", proposalUuid, createdByUuid: opener,
    } })).uuid;
  });

  const open = (targetType: "idea" | "task" | "proposal" | "document", targetUuid: string) =>
    rounds.openRound({ companyUuid: company, targetType, targetUuid, questions: QUESTIONS, actor: agent() });
  const answer = (targetType: "task" | "proposal", targetUuid: string) =>
    rounds.answerRound({ companyUuid: company, targetType, targetUuid, answers: ANSWER, actor: user() });
  const toVerify = () => tasks.updateTask(taskUuid, { status: "to_verify" }, actorContext());
  const submit = () => proposals.submitProposal(proposalUuid, company, actorContext());

  it("materializes the deploy flag and defaults older proposal drafts to false", async () => {
    await proposals.addTaskDraft(proposalUuid, company, {
      uuid: "deploy",
      title: "Release",
      isDeploy: true,
      acceptanceCriteriaItems: [{ description: "Released" }],
      dependsOnDraftUuids: ["t1"],
    });
    await proposals.addTaskDraft(proposalUuid, company, {
      uuid: "cleared",
      title: "Plan",
      isDeploy: true,
      acceptanceCriteriaItems: [{ description: "Planned" }],
      dependsOnDraftUuids: ["deploy"],
    });
    await proposals.updateTaskDraft(proposalUuid, company, "deploy", { title: "Roll out" });
    await proposals.updateTaskDraft(proposalUuid, company, "cleared", { isDeploy: false });

    await submit();
    const approved = await proposals.approveProposal(proposalUuid, company, creator);
    const materialized = await db.task.findMany({
      where: { companyUuid: company, proposalUuid },
      select: { title: true, isDeploy: true },
      orderBy: { title: "asc" },
    });

    expect(materialized).toEqual([
      { title: "Build it", isDeploy: false },
      { title: "Plan", isDeploy: false },
      { title: "Roll out", isDeploy: true },
    ]);
    expect(approved.materializedTasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ draftUuid: "deploy", title: "Roll out", isDeploy: true }),
      expect.objectContaining({ draftUuid: "cleared", title: "Plan", isDeploy: false }),
    ]));
  });

  const gates = {
    task: { target: () => taskUuid, attempt: toVerify, status: async () => (await db.task.findUnique({ where: { uuid: taskUuid } }))!.status, passed: "to_verify", blocked: "in_progress" },
    proposal: { target: () => proposalUuid, attempt: submit, status: async () => (await db.proposal.findUnique({ where: { uuid: proposalUuid } }))!.status, passed: "pending", blocked: "draft" },
  } as const;

  describe.each(["task", "proposal"] as const)("%s", (targetType) => {
    const gate = gates[targetType];

    it.each(["pending_answers", "answered"])("refuses with OPEN_QUESTION_ROUND and the round UUID while the round is %s", async (roundStatus) => {
      const round = await open(targetType, gate.target());
      if (roundStatus === "answered") await answer(targetType, gate.target());
      const error = await gate.attempt().then(() => null, (e: unknown) => e);
      expect(error).toMatchObject({ name: "OpenQuestionRoundError", code: "OPEN_QUESTION_ROUND", status: 409, roundUuid: round.uuid });
      expect((error as Error).message).toContain(round.uuid);
      expect(await gate.status()).toBe(gate.blocked);
    });

    it("succeeds once the round is resolved", async () => {
      const round = await open(targetType, gate.target());
      await answer(targetType, gate.target());
      await rounds.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agent() });
      await gate.attempt();
      expect(await gate.status()).toBe(gate.passed);
    });

    it("succeeds once the round is withdrawn", async () => {
      const round = await open(targetType, gate.target());
      await rounds.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agent() });
      await gate.attempt();
      expect(await gate.status()).toBe(gate.passed);
    });

    it("succeeds with no round at all", async () => {
      await gate.attempt();
      expect(await gate.status()).toBe(gate.passed);
    });
  });

  it("refuses a Proposal submit when a round opens while the proposal is being validated", async () => {
    const findFirst = db.proposal.findFirst.bind(db.proposal);
    let calls = 0;
    let opened: { uuid: string } | null = null;
    const spy = vi.spyOn(db.proposal, "findFirst").mockImplementation(((args: Parameters<typeof findFirst>[0]) => {
      calls += 1;
      if (calls === 2 && !opened) {
        // The second read is validateProposal's, after the early open-round check has passed.
        return open("proposal", proposalUuid).then((round) => { opened = round; return findFirst(args); });
      }
      return findFirst(args);
    }) as typeof db.proposal.findFirst);
    try {
      const error = await submit().then(() => null, (e: unknown) => e);
      expect(opened).not.toBeNull();
      expect(error).toMatchObject({ code: "OPEN_QUESTION_ROUND", roundUuid: opened!.uuid });
    } finally {
      spy.mockRestore();
    }
    expect((await db.proposal.findUnique({ where: { uuid: proposalUuid } }))!.status).toBe("draft");
  });

  it("refuses a second submit of an already-pending proposal", async () => {
    await submit();
    await expect(submit()).rejects.toThrow("Only draft proposals can be submitted for review");
  });

  describe("listOpenRoundTargetUuids (card badges)", () => {
    const list = async (targetType: "idea" | "task" | "proposal" | "document") =>
      (await import("../question-round-gate")).listOpenRoundTargetUuids(company, project, targetType);

    it("lists the project's targets whose round is still open, answered included, and skips closed rounds", async () => {
      await open("task", taskUuid);
      await answer("task", taskUuid);
      await open("document", documentUuid);
      const withdrawn = await open("proposal", proposalUuid);
      await rounds.withdrawRound({ companyUuid: company, roundUuid: withdrawn.uuid, actor: agent() });

      expect(await list("task")).toEqual([taskUuid]);
      expect(await list("document")).toEqual([documentUuid]);
      expect(await list("proposal")).toEqual([]);
    });

    it("leaves out targets in other projects", async () => {
      const other = (await db.project.create({ data: { companyUuid: company, name: "Other" } })).uuid;
      const otherTask = (await db.task.create({ data: {
        companyUuid: company, projectUuid: other, title: "Elsewhere", status: "in_progress",
        assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
      } })).uuid;
      await open("task", otherTask);
      expect(await list("task")).toEqual([]);
    });

    it("counts an Idea round as open only while it is unanswered", async () => {
      await open("idea", ideaUuid);
      expect(await list("idea")).toEqual([ideaUuid]);
      await rounds.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER, actor: user() });
      expect(await list("idea")).toEqual([]);
    });
  });

  it("never blocks on a Document round", async () => {
    await open("document", documentUuid);
    await submit();
    expect((await db.proposal.findUnique({ where: { uuid: proposalUuid } }))!.status).toBe("pending");
  });

  it("does not block a Task on its Idea's open round", async () => {
    await open("idea", ideaUuid);
    await toVerify();
    expect((await db.task.findUnique({ where: { uuid: taskUuid } }))!.status).toBe("to_verify");
  });

  it("does not refuse a Task already in to_verify", async () => {
    await toVerify();
    await open("task", taskUuid);
    await expect(toVerify()).resolves.toMatchObject({ status: "to_verify" });
  });
});
