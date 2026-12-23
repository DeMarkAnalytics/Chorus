// Task moves only see the caller's company and project. Runs the real actions and services on an in-memory database.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { assertRequiredCriteriaPassed, checkDependenciesResolved } from "@/services/task.service";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import type { AuthContext } from "@/types/auth";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../actions";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;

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
  const auth: AuthContext = { type: "user", companyUuid, actorUuid: userUuid };
  return { companyUuid, projectUuid, blocker, blocked, submitted, auth };
}

let own: Awaited<ReturnType<typeof createCompany>>;
let other: typeof own;

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  own = await createCompany("own");
  other = await createCompany("other");
  state.auth = own.auth;
}, 60_000);

afterAll(() => stop?.());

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

  it("refuses another company's task in the dependency and criteria checks", async () => {
    expect(await checkDependenciesResolved(own.companyUuid, other.blocked, own.auth)).toEqual({ resolved: false, blockers: [] });
    await expect(assertRequiredCriteriaPassed(own.companyUuid, other.submitted, db as never)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await checkDependenciesResolved(other.companyUuid, other.blocked, other.auth)).blockers).toHaveLength(1);
    await expect(assertRequiredCriteriaPassed(other.companyUuid, other.submitted, db as never)).rejects.toBeInstanceOf(UnmetCriteriaError);
  });

  it("stays blocked by a task of another company without describing it", async () => {
    const edge = { taskUuid: own.blocked, dependsOnUuid: other.blocker };
    await db.taskDependency.create({ data: edge });
    const { resolved, blockers } = await checkDependenciesResolved(own.companyUuid, own.blocked, own.auth);
    expect(resolved).toBe(false);
    expect(blockers).toHaveLength(2);
    expect(blockers).toEqual(expect.arrayContaining([expect.objectContaining({ uuid: own.blocker }), { hidden: true }]));

    await db.task.update({ where: { uuid: own.blocker }, data: { status: "done" } });
    expect(await checkDependenciesResolved(own.companyUuid, own.blocked, own.auth))
      .toEqual({ resolved: false, blockers: [{ hidden: true }] });
  });
});
