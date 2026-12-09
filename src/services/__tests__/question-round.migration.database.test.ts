import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn() }, controlEventName: (uuid: string) => `control:${uuid}`, transcriptEventName: (uuid: string) => `transcript:${uuid}` }));

const MIGRATION = "20261209170000_generic_question_rounds";
const COMPANY = "c0000000-0000-4000-8000-000000000001";
const PROJECT = "p0000000-0000-4000-8000-000000000001";
const IDEAS = {
  resolved: "i0000000-0000-4000-8000-00000000000a",
  validating: "i0000000-0000-4000-8000-00000000000b",
  pending: "i0000000-0000-4000-8000-00000000000c",
  skipped: "i0000000-0000-4000-8000-00000000000d",
  appended: "i0000000-0000-4000-8000-00000000000e",
};
const VALIDATED_AT = "2026-11-01 10:00:00";

// [round uuid, idea, roundNumber, legacy status, validatedAt, isAppended]
const ROUNDS: Array<[string, string, number, string, string | null, boolean?]> = [
  ["r-a1", IDEAS.resolved, 1, "answered", null],
  ["r-a2", IDEAS.resolved, 2, "validated", VALIDATED_AT],
  ["r-a3", IDEAS.resolved, 3, "needs_followup", null],
  ["r-d1", IDEAS.skipped, 1, "pending_answers", null], // abandoned by a skip
  ["r-b1", IDEAS.validating, 1, "answered", null],
  ["r-b2", IDEAS.validating, 2, "validated", VALIDATED_AT],
  ["r-b3", IDEAS.validating, 3, "needs_followup", null],
  ["r-c1", IDEAS.pending, 1, "answered", null],
  ["r-c2", IDEAS.pending, 2, "pending_answers", null],
  ["r-e1", IDEAS.appended, 1, "answered", null],
  ["r-e2", IDEAS.appended, 2, "pending_answers", null, true], // asked after resolve (R2)
];

async function migrationNames(): Promise<string[]> {
  return (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
}

describe("generic question rounds migration against isolated PostgreSQL", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let before: { rounds: unknown[]; questions: unknown[] };
  let rounds: typeof import("../question-round.service");
  let elaboration: typeof import("../elaboration.service");

  const roundSnapshot = (table: string, ideaColumn: string) =>
    database.query(
      `select id, uuid, "roundNumber", "${ideaColumn}" as idea, "createdByType", "createdByUuid", "validatedAt", "isAppended", "createdAt"
       from "${table}" order by uuid`
    );
  const questionSnapshot = (table: string) =>
    database.query(
      `select id, uuid, "roundUuid", "questionId", text, options, required, "selectedOptionId", "customText",
              "answeredAt", "answeredByType", "answeredByUuid", "issueType", "issueDescription"
       from "${table}" order by uuid`
    );

  beforeAll(async () => {
    database = new PGlite();
    const names = await migrationNames();
    expect(names).toContain(MIGRATION);
    for (const name of names.filter((n) => n < MIGRATION)) {
      await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
    }

    const idea = (uuid: string, status: string, elaborationStatus: string) =>
      database.query(
        `insert into "Idea" (uuid, "companyUuid", "projectUuid", title, status, "elaborationStatus", "createdByUuid", "updatedAt")
         values ($1, $2, $3, $4, $5, $6, $7, now())`,
        [uuid, COMPANY, PROJECT, uuid, status, elaborationStatus, "u-creator"]
      );
    await idea(IDEAS.resolved, "elaborated", "resolved");
    await idea(IDEAS.validating, "elaborating", "validating");
    await idea(IDEAS.pending, "elaborating", "pending_answers");
    await idea(IDEAS.skipped, "elaborated", "resolved");
    await idea(IDEAS.appended, "elaborated", "resolved");

    for (const [uuid, ideaUuid, roundNumber, status, validatedAt, isAppended = false] of ROUNDS) {
      await database.query(
        `insert into "ElaborationRound" (uuid, "companyUuid", "ideaUuid", "roundNumber", status, "createdByType", "createdByUuid", "validatedAt", "isAppended", "updatedAt")
         values ($1, $2, $3, $4, $5, 'agent', 'a-opener', $6, $7, now())`,
        [uuid, COMPANY, ideaUuid, roundNumber, status, validatedAt, isAppended]
      );
      const answered = status !== "pending_answers";
      await database.query(
        `insert into "ElaborationQuestion" (uuid, "roundUuid", "questionId", text, category, options, required,
           "selectedOptionId", "customText", "answeredAt", "answeredByType", "answeredByUuid", "issueType", "issueDescription")
         values ($1, $2, 'q1', 'Scope?', 'scope', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', true,
           $3, $4, $5, $6, $7, $8, $9)`,
        [
          `${uuid}-q1`, uuid,
          answered ? "a" : null, answered ? "because" : null, answered ? "2026-11-02 09:00:00" : null,
          answered ? "user" : null, answered ? "u-answerer" : null,
          status === "needs_followup" ? "ambiguity" : null, status === "needs_followup" ? "unclear" : null,
        ]
      );
    }
    before = {
      rounds: (await roundSnapshot("ElaborationRound", "ideaUuid")).rows,
      questions: (await questionSnapshot("ElaborationQuestion")).rows,
    };

    await database.exec(await readFile(join("prisma/migrations", MIGRATION, "migration.sql"), "utf8"));
    for (const name of (await migrationNames()).filter((n) => n > MIGRATION)) {
      await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
    }

    directory = await mkdtemp(join(tmpdir(), "chorus-question-round-migration-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    rounds = await import("../question-round.service");
    elaboration = await import("../elaboration.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("renames instead of dropping: the SQL has no DROP TABLE or DROP COLUMN", async () => {
    const sql = (await readFile(join("prisma/migrations", MIGRATION, "migration.sql"), "utf8"))
      .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/DROP\s+COLUMN/i);
  });

  it("keeps row counts, ids, UUIDs, round numbers, answer attribution and issue columns", async () => {
    expect((await roundSnapshot("QuestionRound", "targetUuid")).rows).toEqual(before.rounds);
    expect((await questionSnapshot("Question")).rows).toEqual(before.questions);
    expect(await db.questionRound.count({ where: { targetType: "idea" } })).toBe(ROUNDS.length);
  });

  it("maps legacy statuses per Idea resolution", async () => {
    const rows = await db.questionRound.findMany({ orderBy: { uuid: "asc" } });
    const byUuid = Object.fromEntries(rows.map((r) => [r.uuid, r]));
    for (const uuid of ["r-a1", "r-a2", "r-a3", "r-d1", "r-e1"]) {
      expect(byUuid[uuid]).toMatchObject({ status: "resolved", resolvedByUuid: null });
      expect(byUuid[uuid].resolvedAt).toBeInstanceOf(Date);
    }
    expect(byUuid["r-a2"].validatedAt).toEqual(new Date(`${VALIDATED_AT}Z`));
    for (const uuid of ["r-b1", "r-b2", "r-b3", "r-c1"]) {
      expect(byUuid[uuid]).toMatchObject({ status: "answered", resolvedAt: null });
    }
    expect(byUuid["r-c2"].status).toBe("pending_answers");
    expect(byUuid["r-e2"]).toMatchObject({ status: "pending_answers", resolvedAt: null });
  });

  it("hasOpenRound is false for resolved Ideas and true only where a pending_answers round remains", async () => {
    const resolvedIdeas = await db.idea.findMany({ where: { elaborationStatus: "resolved" }, select: { uuid: true } });
    expect(resolvedIdeas.map((i) => i.uuid).sort()).toEqual([IDEAS.resolved, IDEAS.skipped, IDEAS.appended].sort());
    for (const uuid of [IDEAS.resolved, IDEAS.skipped]) {
      expect(await rounds.hasOpenRound("idea", uuid, COMPANY)).toEqual({ open: false });
    }
    // An appended round asks new questions of a resolved Idea, so it stays open.
    expect(await rounds.hasOpenRound("idea", IDEAS.appended, COMPANY)).toEqual({ open: true, roundUuid: "r-e2" });
    expect(await rounds.hasOpenRound("idea", IDEAS.validating, COMPANY)).toEqual({ open: false });
    expect(await rounds.hasOpenRound("idea", IDEAS.pending, COMPANY)).toEqual({ open: true, roundUuid: "r-c2" });
  });

  it("keeps the legacy elaboration view's shape, reporting needs_followup rounds as answered", async () => {
    const view = await elaboration.getElaboration({ companyUuid: COMPANY, ideaUuid: IDEAS.resolved });
    // r-a3 was needs_followup before the migration.
    expect(view.rounds.map((r) => r.status)).toEqual(["answered", "validated", "answered"]);
    expect(view.rounds[2].questions[0].issue).toEqual({ type: "ambiguity", description: "unclear" });
    expect(view.rounds[0].questions[0].answer).toMatchObject({ selectedOptionId: "a", answeredBy: { type: "user", uuid: "u-answerer" } });
    expect(view.summary).toEqual({ totalQuestions: 3, answeredQuestions: 3, validatedRounds: 3, pendingRound: null });
  });

  it("adds the question notification toggles defaulting to true", async () => {
    const pref = await db.notificationPreference.create({ data: { companyUuid: COMPANY, ownerType: "user", ownerUuid: "u-pref" } });
    expect(pref).toMatchObject({ questionsRequested: true, questionsAnswered: true });
  });
});
