import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "../../generated/prisma/client";
import {
  parseTaskScopeFilter,
  taskMatchesScope,
  toBoardScope,
} from "@/app/(dashboard)/projects/[uuid]/tasks/task-scope-filter";
import type { AuthContext } from "@/types/auth";
import { getTask, listBoardTasks, listTasks } from "../task.service";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

const project = { companyUuid: "company", projectUuid: "project" };
const viewer: AuthContext = { type: "user", companyUuid: "company", actorUuid: "viewer" };
const now = Date.parse("2026-12-22T12:00:00Z");
const cutoff = now - 7 * 86_400_000;
const oldCompletion = new Date(cutoff - 1);

type TaskFixture = Omit<Prisma.TaskCreateManyInput, "completedAt"> & { completedAt?: Date | null };

function task(uuid: string, overrides: Partial<TaskFixture> = {}): TaskFixture {
  return { ...project, uuid, title: uuid, createdByUuid: "owner", ...overrides };
}

const fixtures = [
  task("active-proposal", { proposalUuid: "proposal", status: "assigned" }),
  task("active-idea", { ideaUuid: "idea", status: "in_progress" }),
  task("active-unscoped", { status: "to_verify" }),
  task("newest", { proposalUuid: "proposal", status: "done", completedAt: new Date(now) }),
  task("boundary", { ideaUuid: "idea", status: "closed", completedAt: new Date(cutoff) }),
  task("legacy", { ideaUuid: "idea", status: "done" }),
  task("old-proposal", { proposalUuid: "proposal", status: "closed", completedAt: oldCompletion }),
  task("old-idea", { ideaUuid: "idea", status: "done", completedAt: oldCompletion }),
  task("old-other", { ideaUuid: "other", status: "done", completedAt: oldCompletion }),
];

describe("listBoardTasks with Prisma and an isolated database", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let db: PrismaClient;

  beforeAll(async () => {
    database = new PGlite();
    const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
    for (const migration of migrations) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }
    server = new PGLiteSocketServer({ db: database, host: "127.0.0.1", port: 0 });
    await server.start();
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgresql://postgres@${server.getServerConn()}/postgres`, max: 1 }) });
    state.db = db;
    await db.project.create({ data: { companyUuid: project.companyUuid, uuid: project.projectUuid, name: "Board", createdByUuid: "owner" } });
    await db.task.createMany({
      data: [
        ...fixtures,
        ...Array.from({ length: 1001 }, (_, i) => task(`active-${i}`)),
        task("foreign-company", { companyUuid: "other-company", status: "done", completedAt: oldCompletion }),
        task("foreign-project", { projectUuid: "other-project", status: "done", completedAt: oldCompletion }),
      ],
    });
  }, 60_000);

  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await db?.$disconnect();
    await server?.stop();
    await database?.close();
  });

  it("loads every active task and a newest-first Done window, including the cutoff and legacy rows", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const board = await listBoardTasks({ ...project, viewer, scope: null });

    expect(board.doneVisibleDays).toBe(7);
    expect(board.hiddenDoneCount).toBe(3);
    expect(board.tasks.filter((row) => ["done", "closed"].includes(row.status)).map((row) => row.uuid))
      .toEqual(["newest", "boundary", "legacy"]);
    expect(board.tasks.filter((row) => ["open", "assigned", "in_progress", "to_verify"].includes(row.status)))
      .toHaveLength(1004);
  });

  it.each([
    ["proposalUuids=proposal", 1],
    ["ideaUuid=idea", 1],
    ["proposalUuids=proposal&ideaUuid=idea", 2],
    ["proposalUuids=absent&ideaUuid=missing", 0],
  ])("applies scope parity to visible rows and hidden counts for %s", async (query, hiddenCount) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const scope = parseTaskScopeFilter(new URLSearchParams(query));
    const matching = fixtures.filter((row) => taskMatchesScope({
      proposalUuid: row.proposalUuid ?? null,
      ideaUuid: row.ideaUuid,
    }, scope));
    const visible = matching.filter((row) => (row.completedAt?.valueOf() ?? now) >= cutoff);
    const board = await listBoardTasks({ ...project, viewer, scope: toBoardScope(scope) });

    expect(board.tasks.map((row) => row.uuid).sort()).toEqual(visible.map((row) => row.uuid).sort());
    expect(board.hiddenDoneCount).toBe(hiddenCount);
    expect(board.hiddenDoneCount).toBe(matching.length - visible.length);
  });

  it("keeps an explicitly empty scope empty", async () => {
    expect(await listBoardTasks({ ...project, viewer, scope: { proposalUuids: [], ideaUuid: null } }))
      .toEqual({ tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 });
  });

  it("shows every finished task and reports zero hidden with the window disabled", async () => {
    await db.project.update({ where: { uuid: project.projectUuid }, data: { doneVisibleDays: 0 } });
    try {
      const board = await listBoardTasks({ ...project, viewer, scope: { proposalUuids: ["proposal"], ideaUuid: "idea" } });
      expect(board.doneVisibleDays).toBe(0);
      expect(board.hiddenDoneCount).toBe(0);
      expect(board.tasks.filter((row) => ["done", "closed"].includes(row.status)).map((row) => row.uuid))
        .toEqual(["newest", "boundary", "old-idea", "old-proposal", "legacy"]);
    } finally {
      await db.project.update({ where: { uuid: project.projectUuid }, data: { doneVisibleDays: 7 } });
    }
  });

  it("keeps old finished tasks in list and detail, and shows a reopened task on the next board read", async () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    const scope = { proposalUuids: ["proposal"], ideaUuid: null };
    const before = await listBoardTasks({ ...project, viewer, scope });
    expect(before.tasks.some((row) => row.uuid === "old-proposal")).toBe(false);
    expect(before.hiddenDoneCount).toBe(1);
    const list = await listTasks({ ...project, viewer, skip: 0, take: 1000, proposalUuids: ["proposal"] });
    expect(list.tasks.map((row) => row.uuid)).toContain("old-proposal");
    expect(await getTask(project.companyUuid, "old-proposal", viewer)).toMatchObject({ status: "closed" });

    await db.task.update({ where: { uuid: "old-proposal" }, data: { status: "open", completedAt: null } });
    const after = await listBoardTasks({ ...project, viewer, scope });
    expect(after.tasks).toContainEqual(expect.objectContaining({ uuid: "old-proposal", status: "open" }));
    expect(after.hiddenDoneCount).toBe(0);
  });

  it("rejects reads for projects outside the company", async () => {
    await expect(listBoardTasks({ ...project, viewer, companyUuid: "other-company", scope: null }))
      .rejects.toMatchObject({ message: "Project not found" });
  });
});
