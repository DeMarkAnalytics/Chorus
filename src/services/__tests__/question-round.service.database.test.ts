import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import type { QuestionTargetType } from "@/types/question-round";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const emitChange = vi.hoisted(() => vi.fn());
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange, on: vi.fn() }, controlEventName: (uuid: string) => `control:${uuid}`, transcriptEventName: (uuid: string) => `transcript:${uuid}` }));

const QUESTIONS = [
  { id: "q1", text: "Scope?", category: "scope" as const, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
  { id: "q2", text: "Nice to have?", category: "functional" as const, options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }], required: false },
];
const ANSWER_Q1 = [{ questionId: "q1", selectedOptionId: "a", customText: null }];

describe("question-round.service against isolated PostgreSQL", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let svc: typeof import("../question-round.service");

  // Per-test fixture
  let company: string;
  let owner: string; // human owner of `opener`
  let creator: string; // human who created the Idea/Task
  let opener: string; // agent: Idea/Task assignee, Proposal/Document creator
  let other: string; // unrelated agent
  let ideaUuid: string;
  let taskUuid: string;
  let pinnedTaskUuid: string;
  let proposalUuid: string;
  let documentUuid: string;
  let targets: Record<QuestionTargetType, string>;

  const agentActor = (uuid: string) => ({ type: "agent", uuid });
  const userActor = (uuid: string) => ({ type: "user", uuid });

  beforeAll(async () => {
    database = new PGlite();
    for (const migration of (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort()) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }
    directory = await mkdtemp(join(tmpdir(), "chorus-question-round-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    svc = await import("../question-round.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  beforeEach(async () => {
    emitChange.mockClear();
    company = (await db.company.create({ data: { name: `QR ${Math.random()}` } })).uuid;
    owner = (await db.user.create({ data: { companyUuid: company, oidcSub: `owner-${Math.random()}` } })).uuid;
    creator = (await db.user.create({ data: { companyUuid: company, oidcSub: `creator-${Math.random()}` } })).uuid;
    opener = (await db.agent.create({ data: { companyUuid: company, ownerUuid: owner, name: "Opener" } })).uuid;
    other = (await db.agent.create({ data: { companyUuid: company, name: "Other" } })).uuid;
    const project = (await db.project.create({ data: { companyUuid: company, name: "P" } })).uuid;
    ideaUuid = (await db.idea.create({ data: {
      companyUuid: company, projectUuid: project, title: "Idea", status: "elaborating",
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
    } })).uuid;
    taskUuid = (await db.task.create({ data: {
      companyUuid: company, projectUuid: project, title: "Task", status: "in_progress",
      assigneeType: "agent", assigneeUuid: opener, createdByUuid: creator,
    } })).uuid;
    const instance = await db.agentInstance.create({ data: { companyUuid: company, agentUuid: opener, host: "h", cwd: "/w" } });
    pinnedTaskUuid = (await db.task.create({ data: {
      companyUuid: company, projectUuid: project, title: "Pinned", status: "in_progress",
      assigneeType: "agent_instance", assigneeUuid: instance.uuid, createdByUuid: creator, ideaUuid,
    } })).uuid;
    proposalUuid = (await db.proposal.create({ data: {
      companyUuid: company, projectUuid: project, title: "Proposal", inputType: "idea", inputUuids: [ideaUuid],
      createdByUuid: opener, createdByType: "agent",
    } })).uuid;
    documentUuid = (await db.document.create({ data: {
      companyUuid: company, projectUuid: project, type: "prd", title: "Doc", proposalUuid, createdByUuid: opener,
    } })).uuid;
    targets = { idea: ideaUuid, task: taskUuid, proposal: proposalUuid, document: documentUuid };
  });

  const open = (targetType: QuestionTargetType, actor = agentActor(opener), extra: Record<string, unknown> = {}) =>
    svc.openRound({ companyUuid: company, targetType, targetUuid: targets[targetType], questions: QUESTIONS, actor, ...extra });

  const expectCode = async (promise: Promise<unknown>, code: string) => {
    await expect(promise).rejects.toMatchObject({ name: "QuestionRoundError", code });
  };

  describe.each(["idea", "task", "proposal", "document"] as const)("%s target", (targetType) => {
    it("opens, answers and reports the round", async () => {
      const round = await open(targetType);
      expect(round).toMatchObject({ targetType, targetUuid: targets[targetType], roundNumber: 1, status: "pending_answers" });
      expect(round.questions.map((q) => q.questionId)).toEqual(["q1", "q2"]);
      expect(await svc.hasOpenRound(targetType, targets[targetType], company)).toEqual({ open: true, roundUuid: round.uuid });

      const { round: answered, becameAnswered } = await svc.answerRound({
        companyUuid: company, targetType, targetUuid: targets[targetType], answers: ANSWER_Q1, actor: userActor(creator),
      });
      expect(becameAnswered).toBe(true);
      expect(answered.status).toBe("answered");
      expect(answered.questions[0].answer).toMatchObject({ selectedOptionId: "a", answeredBy: { type: "user", uuid: creator } });
      // Idea rounds stop counting as open once answered; other targets stay open until resolved.
      expect((await svc.hasOpenRound(targetType, targets[targetType], company)).open).toBe(targetType !== "idea");

      const listed = await svc.getRounds({ companyUuid: company, targetType, targetUuid: targets[targetType] });
      expect(listed.map((r) => r.uuid)).toEqual([round.uuid]);
      const state = await svc.getQuestionState({ companyUuid: company, targetType, targetUuid: targets[targetType] });
      const summary = await svc.hasOpenRound(targetType, targets[targetType], company);
      expect({ open: state.open, roundUuid: state.pendingRoundUuid ?? undefined }).toEqual(summary);
      expect(state.rounds).toEqual(listed);
    });

    it("finds an answered round without roundUuid only where answered rounds stay open", async () => {
      await open(targetType);
      const target = { companyUuid: company, targetType, targetUuid: targets[targetType], actor: userActor(creator) };
      await svc.answerRound({ ...target, answers: ANSWER_Q1 });
      const optional = svc.answerRound({ ...target, answers: [{ questionId: "q2", selectedOptionId: "y", customText: null }] });
      if (targetType === "idea") {
        await expectCode(optional, "ROUND_NOT_FOUND");
      } else {
        expect((await optional).round.questions[1].answer).toMatchObject({ selectedOptionId: "y" });
      }
    });

    it.skipIf(targetType === "idea")("prefers a pending follow-up round over an answered one when roundUuid is omitted", async () => {
      const target = { companyUuid: company, targetType, targetUuid: targets[targetType], actor: userActor(creator) };
      await open(targetType);
      await svc.answerRound({ ...target, answers: ANSWER_Q1 });
      const followUp = await open(targetType);
      expect(await svc.hasOpenRound(targetType, targets[targetType], company)).toEqual({ open: true, roundUuid: followUp.uuid });
      const state = await svc.getQuestionState({ companyUuid: company, targetType, targetUuid: targets[targetType] });
      expect(state.pendingRoundUuid).toBe(followUp.uuid);
      const { round } = await svc.answerRound({ ...target, answers: ANSWER_Q1 });
      expect(round.uuid).toBe(followUp.uuid);
    });

    it.each(["withdrawn", "resolved"] as const)("writes no answers when the round is %s between the open check and the write", async (closed) => {
      const round = await open(targetType);
      const realFindUnique = db.questionRound.findUnique.bind(db.questionRound);
      // Returns the open snapshot, then closes the round before answerRound writes.
      const spy = vi.spyOn(db.questionRound, "findUnique").mockImplementationOnce((async (args: never) => {
        const snapshot = await realFindUnique(args);
        await db.questionRound.update({ where: { uuid: round.uuid }, data: { status: closed } });
        return snapshot;
      }) as never);
      try {
        await expectCode(svc.answerRound({
          companyUuid: company, targetType, targetUuid: targets[targetType], roundUuid: round.uuid, answers: ANSWER_Q1, actor: userActor(creator),
        }), "ROUND_CLOSED");
      } finally {
        spy.mockRestore();
      }
      const stored = await db.question.findMany({ where: { roundUuid: round.uuid } });
      expect(stored.every((q) => q.answeredAt === null)).toBe(true);
      expect((await db.questionRound.findUniqueOrThrow({ where: { uuid: round.uuid } })).status).toBe(closed);
    });

    it("refuses a non-owner opener with NOT_OWNER", async () => {
      await expectCode(open(targetType, agentActor(other)), "NOT_OWNER");
    });

    it("withdraws an open round (opener only) and then refuses further answers", async () => {
      const round = await open(targetType);
      await expectCode(svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(other) }), "NOT_OWNER");
      const withdrawn = await svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) });
      expect(withdrawn.status).toBe("withdrawn");
      expect(withdrawn.withdrawnAt).not.toBeNull();
      expect(await svc.hasOpenRound(targetType, targets[targetType], company)).toEqual({ open: false });
      await expectCode(svc.answerRound({
        companyUuid: company, targetType, targetUuid: targets[targetType], roundUuid: round.uuid, answers: ANSWER_Q1, actor: userActor(creator),
      }), "ROUND_CLOSED");
      await expectCode(svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "ROUND_CLOSED");
    });
  });

  describe.each(["task", "proposal", "document"] as const)("resolve on a %s round", (targetType) => {
    it("lets only the opener resolve an answered round, then closes it", async () => {
      const round = await open(targetType);
      await expectCode(svc.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "INVALID_PARAM");
      await svc.answerRound({ companyUuid: company, targetType, targetUuid: targets[targetType], answers: ANSWER_Q1, actor: userActor(creator) });
      await expectCode(svc.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(other) }), "NOT_OWNER");

      const resolved = await svc.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) });
      expect(resolved).toMatchObject({ status: "resolved", resolvedByUuid: opener });
      expect(await svc.hasOpenRound(targetType, targets[targetType], company)).toEqual({ open: false });
      await expectCode(svc.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "ROUND_CLOSED");
      await expectCode(svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "ROUND_CLOSED");
    });

    it("accepts later answers to optional questions on an answered round without re-firing becameAnswered", async () => {
      await open(targetType);
      await svc.answerRound({ companyUuid: company, targetType, targetUuid: targets[targetType], answers: ANSWER_Q1, actor: userActor(creator) });
      const round = (await svc.getRounds({ companyUuid: company, targetType, targetUuid: targets[targetType] }))[0];
      const again = await svc.answerRound({
        companyUuid: company, targetType, targetUuid: targets[targetType], roundUuid: round.uuid,
        answers: [{ questionId: "q2", selectedOptionId: null, customText: "later" }], actor: agentActor(other),
      });
      expect(again.becameAnswered).toBe(false);
      expect(again.round.questions[1].answer).toMatchObject({ customText: "later" });
    });
  });

  describe("Idea rounds", () => {
    it("refuse a per-round resolve with INVALID_PARAM", async () => {
      const round = await open("idea");
      await expectCode(svc.resolveRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "INVALID_PARAM");
    });

    it("are resolved together when the Idea's elaboration is resolved", async () => {
      const elaboration = await import("../elaboration.service");
      await open("idea");
      await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
      await elaboration.resolveElaboration({ companyUuid: company, ideaUuid, actorUuid: opener, actorType: "agent" });
      const [round] = await svc.getRounds({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid });
      expect(round).toMatchObject({ status: "resolved", resolvedByUuid: opener });
      // The legacy view keeps showing the round as answered.
      const legacy = (await elaboration.getElaboration({ companyUuid: company, ideaUuid })).rounds[0];
      expect(legacy.status).toBe("answered");
      expect(legacy).not.toHaveProperty("storedStatus");
      // Only the UI path adds the stored status the panel decides read-only from.
      expect((await elaboration.getElaboration({ companyUuid: company, ideaUuid, includeStoredStatus: true })).rounds[0].storedStatus).toBe("resolved");
      expect(await svc.hasOpenRound("idea", ideaUuid, company)).toEqual({ open: false });
    });

    it("resets elaborationStatus after the only pending round is withdrawn, and hides it from the legacy view", async () => {
      const elaboration = await import("../elaboration.service");
      const round = await open("idea");
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationStatus).toBe("pending_answers");
      await svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) });
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationStatus).toBeNull();
      expect((await elaboration.getElaboration({ companyUuid: company, ideaUuid })).rounds).toEqual([]);
    });

    it("moves elaborationStatus to validating when an answered round remains after a withdraw", async () => {
      await open("idea");
      await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
      const second = await open("idea");
      expect(second.roundNumber).toBe(2);
      await svc.withdrawRound({ companyUuid: company, roundUuid: second.uuid, actor: agentActor(opener) });
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationStatus).toBe("validating");
    });

    it("leaves a resolved Idea resolved when a late answer completes a round", async () => {
      const elaboration = await import("../elaboration.service");
      await open("idea");
      // The Idea resolves after answerElaboration reads it but before its write.
      const realFindFirst = db.idea.findFirst.bind(db.idea);
      const spy = vi.spyOn(db.idea, "findFirst").mockImplementation((async (args: never) => {
        const snapshot = await realFindFirst(args);
        await db.idea.update({ where: { uuid: ideaUuid }, data: { elaborationStatus: "resolved" } });
        return snapshot;
      }) as never);
      try {
        await elaboration.answerElaboration({ companyUuid: company, ideaUuid, actorUuid: creator, actorType: "user", answers: ANSWER_Q1 });
      } finally {
        spy.mockRestore();
      }
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationStatus).toBe("resolved");
    });

    it("reports becameAnswered false when the round is resolved before the answer completes it", async () => {
      await open("idea");
      const realFindFirst = db.idea.findFirst.bind(db.idea);
      const spy = vi.spyOn(db.idea, "findFirst").mockImplementation((async (args: never) => {
        const snapshot = await realFindFirst(args);
        await db.questionRound.updateMany({ where: { targetUuid: ideaUuid }, data: { status: "resolved" } });
        return snapshot;
      }) as never);
      try {
        const result = await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
        expect(result.becameAnswered).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it("reports becameAnswered false when a concurrent answer completes the round first", async () => {
      await open("idea");
      const realFindFirst = db.idea.findFirst.bind(db.idea);
      const spy = vi.spyOn(db.idea, "findFirst").mockImplementation((async (args: never) => {
        const snapshot = await realFindFirst(args);
        await db.questionRound.updateMany({ where: { targetUuid: ideaUuid }, data: { status: "answered" } });
        return snapshot;
      }) as never);
      try {
        const result = await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
        expect(result.becameAnswered).toBe(false);
      } finally {
        spy.mockRestore();
      }
    });

    it("does not clear the status of a round opened while a withdraw syncs the Idea", async () => {
      const elaboration = await import("../elaboration.service");
      await open("idea");
      const stale = await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } });
      await db.questionRound.updateMany({ where: { targetUuid: ideaUuid }, data: { status: "withdrawn" } });
      // A concurrent open bumps the Idea after the withdraw's read.
      const spy = vi.spyOn(db.idea, "findFirst").mockImplementation((async () => {
        await db.idea.update({
          where: { uuid: ideaUuid },
          data: { elaborationStatus: "pending_answers", updatedAt: new Date(stale.updatedAt.getTime() + 1) },
        });
        return stale;
      }) as never);
      try {
        await elaboration.syncIdeaAfterWithdraw(company, ideaUuid);
      } finally {
        spy.mockRestore();
      }
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationStatus).toBe("pending_answers");
    });

    it("let an idea:admin gateway withdraw, but not open", async () => {
      const round = await open("idea");
      await expectCode(open("idea", agentActor(other)), "NOT_OWNER");
      const withdrawn = await svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(other), actorIsIdeaAdmin: true });
      expect(withdrawn.status).toBe("withdrawn");
    });

    it("refuse to withdraw an answered round", async () => {
      const round = await open("idea");
      await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
      await expectCode(svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) }), "ROUND_CLOSED");
    });

    it("keep the opener's depth, defaulting to the Idea's current depth", async () => {
      await open("idea", agentActor(opener), { depth: "comprehensive" });
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationDepth).toBe("comprehensive");
      await svc.answerRound({ companyUuid: company, targetType: "idea", targetUuid: ideaUuid, answers: ANSWER_Q1, actor: userActor(creator) });
      await open("idea");
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).elaborationDepth).toBe("comprehensive");
    });
  });

  describe("ownership", () => {
    it("lets the agent behind an agent_instance assignee open on a task", async () => {
      targets.task = pinnedTaskUuid;
      expect((await open("task")).targetUuid).toBe(pinnedTaskUuid);
    });

    it("lets the human owner of the assigned agent open on a task, with named addressees", async () => {
      const round = await open("task", userActor(owner), { addressees: [{ type: "user", uuid: creator }] });
      expect(round.createdBy).toEqual({ type: "user", uuid: owner });
      expect(round.addressees).toEqual([{ type: "user", uuid: creator }]);
    });

    it("refuses an unrelated human on a task", async () => {
      await expectCode(open("task", userActor(creator), { addressees: [{ type: "user", uuid: owner }] }), "NOT_OWNER");
    });

    it("refuses a task whose assignee is unset", async () => {
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: null, assigneeUuid: null } });
      await expectCode(open("task", userActor(owner), { addressees: [{ type: "user", uuid: creator }] }), "NOT_OWNER");
    });

    it("canOpenRound answers the same question without opening", async () => {
      expect(await svc.canOpenRound({ companyUuid: company, targetType: "proposal", targetUuid: proposalUuid }, agentActor(opener))).toBe(true);
      expect(await svc.canOpenRound({ companyUuid: company, targetType: "document", targetUuid: documentUuid }, agentActor(other))).toBe(false);
    });
  });

  describe("addressees", () => {
    it("defaults an Idea or Task round to the target's creator plus the opener's owner", async () => {
      expect((await open("idea")).addressees).toEqual([{ type: "user", uuid: creator }, { type: "user", uuid: owner }]);
      expect((await open("task")).addressees).toEqual([{ type: "user", uuid: creator }, { type: "user", uuid: owner }]);
    });

    it("defaults a Proposal or Document round to the opener's owner plus the linked Idea's creator", async () => {
      expect((await open("proposal")).addressees).toEqual([{ type: "user", uuid: owner }, { type: "user", uuid: creator }]);
      expect((await open("document")).addressees).toEqual([{ type: "user", uuid: owner }, { type: "user", uuid: creator }]);
    });

    it("dedupes named addressees and drops the opener", async () => {
      const round = await open("task", agentActor(opener), {
        addressees: [{ type: "user", uuid: creator }, { type: "user", uuid: creator }, { type: "agent", uuid: opener }],
      });
      expect(round.addressees).toEqual([{ type: "user", uuid: creator }]);
    });

    it("requires a human opener to name addressees", async () => {
      await expectCode(open("task", userActor(owner)), "INVALID_PARAM");
    });

    it("rejects malformed addressees", async () => {
      await expectCode(open("task", agentActor(opener), { addressees: "x" }), "INVALID_PARAM");
      await expectCode(open("task", agentActor(opener), { addressees: [{ type: "team", uuid: "x" }] }), "INVALID_PARAM");
    });
  });

  describe("validation and error codes", () => {
    it("rejects an unknown target type and a missing target", async () => {
      await expectCode(svc.openRound({ companyUuid: company, targetType: "comment" as never, targetUuid: "x", questions: QUESTIONS, actor: agentActor(opener) }), "INVALID_PARAM");
      await expectCode(svc.openRound({ companyUuid: company, targetType: "task", targetUuid: "missing", questions: QUESTIONS, actor: agentActor(opener) }), "INVALID_PARAM");
      await expectCode(svc.hasOpenRound("comment" as never, "x", company), "INVALID_PARAM");
      await expectCode(svc.getRounds({ companyUuid: company, targetType: "nope" as never, targetUuid: "x" }), "INVALID_PARAM");
    });

    it("rejects malformed questions with INVALID_QUESTIONS", async () => {
      await expectCode(svc.openRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, questions: [], actor: agentActor(opener) }), "INVALID_QUESTIONS");
      await expectCode(svc.openRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, actor: agentActor(opener),
        questions: [{ ...QUESTIONS[0], options: [{ id: "a", label: "A" }] }] }), "INVALID_QUESTIONS");
    });

    it("rejects duplicate or missing question ids", async () => {
      await expectCode(open("task", agentActor(opener), { questions: [QUESTIONS[0], QUESTIONS[0]] }), "INVALID_QUESTIONS");
      await expectCode(open("task", agentActor(opener), { questions: [{ ...QUESTIONS[0], id: "" }] }), "INVALID_QUESTIONS");
    });

    it("rejects addressees outside the company, of the wrong type, or too many", async () => {
      await expectCode(open("task", agentActor(opener), { addressees: [{ type: "user", uuid: "nobody" }] }), "INVALID_PARAM");
      await expectCode(open("task", agentActor(opener), { addressees: [{ type: "agent", uuid: creator }] }), "INVALID_PARAM");
      const many = Array.from({ length: svc.MAX_ADDRESSEES + 1 }, () => ({ type: "user", uuid: creator }));
      await expectCode(open("task", agentActor(opener), { addressees: many }), "INVALID_PARAM");
      const round = await open("task", agentActor(opener), { addressees: [{ type: "agent", uuid: other }] });
      expect(round.addressees).toEqual([{ type: "agent", uuid: other }]);
    });

    it("refuses to overwrite an answer once the round is answered", async () => {
      const round = await open("task");
      await svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: ANSWER_Q1, actor: userActor(creator) });
      await expectCode(svc.answerRound({
        companyUuid: company, targetType: "task", targetUuid: taskUuid, roundUuid: round.uuid, answers: [{ questionId: "q1", selectedOptionId: "b", customText: null }], actor: agentActor(other),
      }), "INVALID_PARAM");
    });

    it("refuses an Idea round on an unclaimed Idea, and past the cap, with INVALID_PARAM", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { status: "open" } });
      await expectCode(open("idea"), "INVALID_PARAM");
      await db.idea.update({ where: { uuid: ideaUuid }, data: { status: "elaborating" } });
      for (let n = 1; n <= svc.MAX_ROUNDS_PER_TARGET; n++) {
        await db.questionRound.create({ data: { companyUuid: company, targetType: "idea", targetUuid: ideaUuid, roundNumber: n, status: "answered", createdByType: "agent", createdByUuid: opener } });
      }
      await expectCode(open("idea"), "INVALID_PARAM");
    });

    it("reports a round-number collision from a concurrent open as INVALID_PARAM", async () => {
      await db.questionRound.create({ data: { companyUuid: company, targetType: "task", targetUuid: taskUuid, roundNumber: 2, createdByType: "agent", createdByUuid: opener } });
      await expectCode(open("task"), "INVALID_PARAM");
    });

    it("writes no answer when any answer in the request is invalid", async () => {
      const round = await open("task");
      await expectCode(svc.answerRound({
        companyUuid: company, targetType: "task", targetUuid: taskUuid,
        answers: [...ANSWER_Q1, { questionId: "q2", selectedOptionId: "zz", customText: null }], actor: userActor(creator),
      }), "INVALID_PARAM");
      const [stored] = await svc.getRounds({ companyUuid: company, targetType: "task", targetUuid: taskUuid });
      expect(stored.uuid).toBe(round.uuid);
      expect(stored.questions.map((q) => q.answer)).toEqual([null, null]);
    });

    it("never moves a closed round back to answered", async () => {
      const round = await open("task");
      await svc.withdrawRound({ companyUuid: company, roundUuid: round.uuid, actor: agentActor(opener) });
      expect(await svc.markAnswered(round.uuid)).toBe(false);
      expect((await db.questionRound.findUniqueOrThrow({ where: { uuid: round.uuid } })).status).toBe("withdrawn");
    });

    it("gives rounds opened through the legacy startElaboration path the default addressees", async () => {
      const elaboration = await import("../elaboration.service");
      const started = await elaboration.startElaboration({
        companyUuid: company, ideaUuid, actorUuid: opener, actorType: "agent", depth: "minimal", questions: QUESTIONS,
      });
      const row = await db.questionRound.findUniqueOrThrow({ where: { uuid: started.uuid } });
      expect(row.addressees).toEqual([{ type: "user", uuid: creator }, { type: "user", uuid: owner }]);
    });

    it("rejects depth on a non-Idea target", async () => {
      await expectCode(open("task", agentActor(opener), { depth: "minimal" }), "INVALID_PARAM");
    });

    it("caps rounds per target", async () => {
      for (let i = 0; i < svc.MAX_ROUNDS_PER_TARGET; i++) await open("document");
      await expectCode(open("document"), "INVALID_PARAM");
    });

    it("reports missing rounds and bad answers", async () => {
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: ANSWER_Q1, actor: userActor(creator) }), "ROUND_NOT_FOUND");
      await expectCode(svc.resolveRound({ companyUuid: company, roundUuid: "missing", actor: agentActor(opener) }), "ROUND_NOT_FOUND");
      const round = await open("task");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "proposal", targetUuid: proposalUuid, roundUuid: round.uuid, answers: ANSWER_Q1, actor: userActor(creator) }), "ROUND_NOT_FOUND");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: [], actor: userActor(creator) }), "INVALID_PARAM");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: [{ questionId: "zz", selectedOptionId: "a", customText: null }], actor: userActor(creator) }), "INVALID_PARAM");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: [{ questionId: "q1", selectedOptionId: "zz", customText: null }], actor: userActor(creator) }), "INVALID_PARAM");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: [{ questionId: "q1", selectedOptionId: null, customText: " " }], actor: userActor(creator) }), "INVALID_PARAM");
      await open("task");
      await expectCode(svc.answerRound({ companyUuid: company, targetType: "task", targetUuid: taskUuid, answers: ANSWER_Q1, actor: userActor(creator) }), "INVALID_PARAM");
    });

    it("emits a change event for the target on each mutation", async () => {
      await open("task");
      expect(emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: taskUuid, action: "updated" }));
    });
  });
});
