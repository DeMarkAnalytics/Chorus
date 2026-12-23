// Task moves only see the caller's company and project. Runs the real actions and services on an in-memory database.
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { checkAcceptanceCriteriaGate, checkDependenciesResolved } from "@/services/task.service";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../actions";

let database: PGlite;
let server: PGLiteSocketServer;
let db: PrismaClient;

/** A company with a task blocked by another task, and a submitted task with an unmet criterion. */
async function createCompany(name: string) {
  const { uuid: companyUuid } = await db.company.create({ data: { name } });
  const { uuid: userUuid } = await db.user.create({ data: { companyUuid, name, oidcSub: name } });
  const { uuid: projectUuid } = await db.project.create({ data: { companyUuid, name, createdByUuid: userUuid } });
  const task = async (title: string, status: string) =>
    (await db.task.create({ data: { companyUuid, projectUuid, title, status, createdByUuid: userUuid } })).uuid;
  const blocker = await task(`${name} blocker`, "open");
  const blocked = await task(`${name} blocked`, "assigned");
  const submitted = await task(`${name} submitted`, "to_verify");
  await db.taskDependency.create({ data: { taskUuid: blocked, dependsOnUuid: blocker } });
  await db.acceptanceCriterion.create({ data: { taskUuid: submitted, description: `${name} criterion` } });
  return { companyUuid, projectUuid, blocker, blocked, submitted, auth: { type: "user", companyUuid, actorUuid: userUuid } };
}

let own: Awaited<ReturnType<typeof createCompany>>;
let other: typeof own;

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
  own = await createCompany("own");
  other = await createCompany("other");
  state.auth = own.auth;
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await database?.close();
});

describe("task moves with two companies", () => {
  it("shows the caller's own blockers and criteria", async () => {
    expect(await moveTaskToColumnAction(own.blocked, "in_progress", own.projectUuid))
      .toMatchObject({ success: false, blocked: true, blockers: [{ uuid: own.blocker }] });
    expect(await moveTaskToColumnAction(own.submitted, "done", own.projectUuid))
      .toMatchObject({ success: false, gateBlocked: true, unresolvedCriteria: [{ description: "own criterion" }] });
  });

  it.each([["blocked", "in_progress"], ["submitted", "done"]] as const)(
    "answers the same for another company's %s task as for a missing one", async (key, column) => {
      const missing = await moveTaskToColumnAction(randomUUID(), column, own.projectUuid);
      expect(missing).toEqual({ success: false, error: "Task not found" });
      for (const projectUuid of [own.projectUuid, other.projectUuid]) {
        expect(await moveTaskToColumnAction(other[key], column, projectUuid)).toEqual(missing);
      }
      expect(await forceMoveTaskToColumnAction(other[key], "in_progress")).toEqual(missing);
    },
  );

  it("refuses a task outside the given project", async () => {
    expect(await moveTaskToColumnAction(own.blocked, "in_progress", other.projectUuid))
      .toEqual({ success: false, error: "Task not found" });
  });

  it("scopes the dependency and criteria lookups to the company", async () => {
    expect(await checkDependenciesResolved(own.companyUuid, other.blocked)).toEqual({ resolved: true, blockers: [] });
    expect(await checkAcceptanceCriteriaGate(own.companyUuid, other.submitted)).toEqual({ allowed: true });
    expect((await checkDependenciesResolved(other.companyUuid, other.blocked)).blockers).toHaveLength(1);
    expect((await checkAcceptanceCriteriaGate(other.companyUuid, other.submitted)).allowed).toBe(false);
  });
});
