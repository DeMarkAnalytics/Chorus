import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

// CAPTURE_LEGACY_FIXTURE=1 at the commit before the generic-rounds migration (0f792268^) rewrites the fixture.
const CAPTURE = process.env.CAPTURE_LEGACY_FIXTURE === "1";
const FIXTURE = join("src/services/__tests__/fixtures", "elaboration-legacy-0f792268-parent.json");
const MIGRATION = "20261209170000_generic_question_rounds";
const COMPANY = "c0000000-0000-4000-8000-000000000001";
const PROJECT = "p0000000-0000-4000-8000-000000000001";
const CREATED_AT = "2026-11-01 09:00:00";
const VALIDATED_AT = "2026-11-01 10:00:00";
const ANSWERED_AT = "2026-11-02 09:00:00";

// [idea uuid, idea status, elaborationStatus]
const IDEAS: Array<[string, string, string]> = [
  ["i-resolved", "elaborated", "resolved"],
  ["i-validating", "elaborating", "validating"],
  ["i-pending", "elaborating", "pending_answers"],
  ["i-skipped", "elaborated", "resolved"],
];

// [round uuid, idea, roundNumber, legacy status, validatedAt, required-question answered]
const ROUNDS: Array<[string, string, number, string, string | null, boolean]> = [
  ["r-a1", "i-resolved", 1, "answered", null, true],
  ["r-a2", "i-resolved", 2, "validated", VALIDATED_AT, true],
  ["r-a3", "i-resolved", 3, "needs_followup", null, true],
  ["r-b1", "i-validating", 1, "answered", null, true],
  ["r-b2", "i-validating", 2, "validated", VALIDATED_AT, true],
  ["r-b3", "i-validating", 3, "needs_followup", null, true],
  ["r-c1", "i-pending", 1, "answered", null, true],
  ["r-c2", "i-pending", 2, "pending_answers", null, false],
  ["r-d1", "i-skipped", 1, "pending_answers", null, false],
];

// Round statuses the tech design's "Migration status mapping" changes on purpose; everything else must match.
const DESIGNED_STATUS_CHANGES: Record<string, [string, string]> = {
  "r-a3": ["needs_followup", "answered"],
  "r-b2": ["validated", "answered"],
  "r-b3": ["needs_followup", "answered"],
};

async function migrationNames(): Promise<string[]> {
  return (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
}

describe("elaboration legacy response contract", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let elaboration: typeof import("../elaboration.service");

  beforeAll(async () => {
    database = new PGlite();
    for (const name of (await migrationNames()).filter((n) => n < MIGRATION)) {
      await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
    }
    for (const [uuid, status, elaborationStatus] of IDEAS) {
      await database.query(
        `insert into "Idea" (uuid, "companyUuid", "projectUuid", title, status, "elaborationStatus", "elaborationDepth", "assigneeType", "assigneeUuid", "createdByUuid", "createdAt", "updatedAt")
         values ($1, $2, $3, $1, $4, $5, 'standard', 'agent', 'a-opener', 'u-creator', $6, $6)`,
        [uuid, COMPANY, PROJECT, status, elaborationStatus, CREATED_AT]
      );
    }
    for (const [uuid, ideaUuid, roundNumber, status, validatedAt, answered] of ROUNDS) {
      await database.query(
        `insert into "ElaborationRound" (uuid, "companyUuid", "ideaUuid", "roundNumber", status, "createdByType", "createdByUuid", "validatedAt", "isAppended", "createdAt", "updatedAt")
         values ($1, $2, $3, $4, $5, 'agent', 'a-opener', $6, false, $7, $7)`,
        [uuid, COMPANY, ideaUuid, roundNumber, status, validatedAt, CREATED_AT]
      );
      const followup = status === "needs_followup";
      await database.query(
        `insert into "ElaborationQuestion" (uuid, "roundUuid", "questionId", text, category, options, required,
           "selectedOptionId", "customText", "answeredAt", "answeredByType", "answeredByUuid", "issueType", "issueDescription")
         values ($1, $2, 'q1', 'Scope?', 'scope', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', true,
           $3, $4, $5, $6, $7, $8, $9),
                ($10, $2, 'q2', 'Notes?', 'functional', '[{"id":"x","label":"X"},{"id":"y","label":"Y"}]', false,
           null, null, null, null, null, null, null)`,
        [
          `${uuid}-q1`, uuid,
          answered ? "a" : null, answered ? "because" : null, answered ? ANSWERED_AT : null,
          answered ? "user" : null, answered ? "u-answerer" : null,
          followup ? "ambiguity" : null, followup ? "unclear" : null,
          `${uuid}-q2`,
        ]
      );
    }
    if (!CAPTURE) {
      for (const name of (await migrationNames()).filter((n) => n >= MIGRATION)) {
        await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
      }
    }

    directory = await mkdtemp(join(tmpdir(), "chorus-elaboration-contract-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    elaboration = await import("../elaboration.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  // Values minted at call time (new UUIDs, "now" timestamps) are masked so both runs compare.
  const normalize = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, v) => {
    if (typeof v !== "string") return v;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) return "<uuid>";
    if (/^\d{4}-\d{2}-\d{2}T/.test(v) && !v.startsWith("2026-11-0")) return "<now>";
    return v;
  }));

  // Reads first, then one answer and one new round, so every elaboration tool response is covered.
  const responses = async () => {
    const out: Record<string, unknown> = {};
    for (const [uuid] of IDEAS) {
      out[uuid] = normalize(await elaboration.getElaboration({ companyUuid: COMPANY, ideaUuid: uuid }));
    }
    out["answer:r-c2"] = normalize(await elaboration.answerElaboration({
      companyUuid: COMPANY, ideaUuid: "i-pending", roundUuid: "r-c2", actorUuid: "u-answerer", actorType: "user",
      answers: [{ questionId: "q1", selectedOptionId: "b", customText: null }],
    }));
    out["start:i-pending"] = normalize(await elaboration.startElaboration({
      companyUuid: COMPANY, ideaUuid: "i-pending", actorUuid: "a-opener", actorType: "agent", depth: "standard",
      questions: [{ id: "q9", text: "Rollout?", category: "scope", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }],
    }));
    return out;
  };

  it.runIf(CAPTURE)("captures the legacy fixture", async () => {
    await writeFile(FIXTURE, `${JSON.stringify(await responses(), null, 2)}\n`);
  });

  it.skipIf(CAPTURE)("elaboration responses match the pre-migration fixture except the designed status mapping", async () => {
    const legacy = JSON.parse(await readFile(FIXTURE, "utf8")) as Record<string, { rounds?: Array<{ uuid: string; status: string }> }>;
    const expected = structuredClone(legacy);
    for (const response of Object.values(expected)) {
      for (const round of response.rounds ?? []) {
        const change = DESIGNED_STATUS_CHANGES[round.uuid];
        if (change) {
          expect(round.status).toBe(change[0]);
          round.status = change[1];
        }
      }
    }
    expect(await responses()).toEqual(expected);
  });

  it.skipIf(CAPTURE)("keeps the issue field and validated status on a resolved Idea", async () => {
    const { rounds } = await elaboration.getElaboration({ companyUuid: COMPANY, ideaUuid: "i-resolved" });
    expect(rounds.map((r) => [r.uuid, r.status])).toEqual([["r-a1", "answered"], ["r-a2", "validated"], ["r-a3", "answered"]]);
    const followup = rounds[2].questions.find((q) => q.questionId === "q1");
    expect(followup?.issue).toEqual({ type: "ambiguity", description: "unclear" });
  });

  it.skipIf(CAPTURE)("reports a resolved round with unanswered required questions as pending_answers", async () => {
    const stored = await db.questionRound.findFirst({ where: { uuid: "r-d1" }, select: { status: true } });
    expect(stored?.status).toBe("resolved");
    const view = await elaboration.getElaboration({ companyUuid: COMPANY, ideaUuid: "i-skipped" });
    expect(view.rounds.map((r) => r.status)).toEqual(["pending_answers"]);
    expect(view.summary).toMatchObject({ validatedRounds: 0, pendingRound: 1 });
  });

  it.skipIf(CAPTURE)("refuses answers on a skipped Idea's round with ROUND_CLOSED naming the resolved Idea", async () => {
    await expect(elaboration.answerElaboration({
      companyUuid: COMPANY, ideaUuid: "i-skipped", roundUuid: "r-d1", actorUuid: "u-answerer", actorType: "user",
      answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
    })).rejects.toMatchObject({ code: "ROUND_CLOSED", message: expect.stringContaining("elaboration is already resolved") });
    const stored = await db.question.findFirst({ where: { uuid: "r-d1-q1" }, select: { answeredAt: true } });
    expect(stored?.answeredAt).toBeNull();
  });
});
