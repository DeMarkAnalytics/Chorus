// Every call that can set a task to done enforces its required acceptance criteria.
// Runs the real actions, route, tool and services on an in-memory database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { PATCH } from "@/app/api/tasks/[uuid]/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { DESIGN_TASK_UNAPPROVED_MESSAGE } from "@/services/task.service";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import type { AgentAuthContext } from "@/types/auth";
import { verifyTaskFromPending } from "../../pending/actions";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../[uuid]/tasks/actions";
import { updateTaskStatusAction, verifyTaskAction } from "../[uuid]/tasks/[taskUuid]/actions";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let admin: AgentAuthContext;

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  admin = await adminAgent(world);
}, 60_000);
afterAll(() => stop?.());
beforeEach(() => { state.auth = world.person; });

type Criterion = { required: boolean; status: string };
const newTask = async (criteria: Criterion[], status = "to_verify") => (await db.task.create({ data: {
  companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Task", status, createdByUuid: world.person.actorUuid,
  acceptanceCriteriaItems: { create: criteria.map((item, sortOrder) => ({ description: `criterion ${sortOrder}`, sortOrder, ...item })) },
} })).uuid;
const stored = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid }, include: { acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" } } } });
const activities = (uuid: string) => db.activity.count({ where: { targetUuid: uuid } });

const message = /^Not all required acceptance criteria are passed\. Required: 2, Passed: 1/;
const unresolved = [expect.objectContaining({ description: "criterion 1", required: true })];
const entryPoints: Record<string, { finish: (uuid: string) => Promise<unknown>; refused: unknown; finished: unknown }> = {
  "task detail panel": { finish: verifyTaskAction, refused: { success: false, error: expect.stringMatching(message) }, finished: { success: true } },
  "task status action": {
    finish: (uuid) => updateTaskStatusAction(uuid, "done"),
    refused: { success: false, error: expect.stringMatching(message) }, finished: { success: true },
  },
  "Pending inline verify": {
    finish: async (uuid) => verifyTaskFromPending(uuid, (await stored(uuid)).updatedAt.toISOString()),
    refused: { success: false, error: expect.stringMatching(message) }, finished: { success: true },
  },
  "board drag to Done": {
    finish: (uuid) => moveTaskToColumnAction(uuid, "done", world.projectUuid),
    refused: { success: false, error: expect.stringMatching(message), gateBlocked: true, unresolvedCriteria: unresolved },
    finished: { success: true },
  },
  "REST PATCH": {
    finish: (uuid) => callRoute(PATCH, { uuid }, { status: "done" }, "PATCH"),
    refused: { status: 400, body: { success: false, error: {
      code: "BAD_REQUEST", message: expect.stringMatching(message), details: { unresolvedCriteria: unresolved },
    } } },
    finished: { status: 200, body: { success: true, data: { status: "done" } } },
  },
  "chorus_admin_verify_task": {
    finish: (uuid) => mcpTools((server) => registerAdminTools(server, admin)).call("chorus_admin_verify_task", { taskUuid: uuid }),
    refused: { isError: true, text: expect.stringMatching(/^Cannot verify task: Not all required acceptance criteria are passed/) },
    finished: { isError: false },
  },
};

describe.each(Object.entries(entryPoints))("%s", (_name, { finish, refused, finished }) => {
  it.each(["pending", "failed"])("refuses a task with a required criterion that is %s, and changes nothing", async (status) => {
    const uuid = await newTask([{ required: true, status: "passed" }, { required: true, status }, { required: false, status: "pending" }]);
    const before = await stored(uuid);
    expect(await finish(uuid)).toMatchObject(refused as object);
    expect(await stored(uuid)).toEqual(before);
    expect(await activities(uuid)).toBe(0);
  });

  it.each([
    ["every required criterion has passed", [{ required: true, status: "passed" }, { required: false, status: "failed" }]],
    ["it has no criteria", []],
  ])("finishes a task when %s", async (_label, criteria) => {
    const uuid = await newTask(criteria);
    expect(await finish(uuid)).toMatchObject(finished as object);
    expect(await stored(uuid)).toMatchObject({ status: "done", completedAt: expect.any(Date) });
  });

  it("says why a design task cannot be verified yet, and changes nothing", async () => {
    const uuid = await newTask([]);
    await db.task.update({ where: { uuid }, data: { isDesign: true } });
    const before = await stored(uuid);
    // The MCP server turns a tool's throw into an error reply.
    const reply = await finish(uuid).catch((error: Error) => error.message);
    expect(JSON.stringify(reply)).toContain(DESIGN_TASK_UNAPPROVED_MESSAGE);
    expect(await stored(uuid)).toEqual(before);
    expect(await activities(uuid)).toBe(0);
  });
});

it.each(["task detail panel", "Pending inline verify", "board drag to Done"])("%s keeps an unexpected error to itself", async (name) => {
  const uuid = await newTask([]);
  const failing = new Proxy(db, { get: (target, key) => key === "$transaction"
    ? async () => { throw new Error("connection string"); }
    : Reflect.get(target, key) });
  state.db = failing;
  try {
    expect(await entryPoints[name].finish(uuid)).toEqual({ success: false, error: expect.stringMatching(/^Failed to (verify|move) task$/) });
  } finally {
    state.db = db;
  }
});

it("a refusal keeps criterion text out of what the logger prints", () => {
  const error = new UnmetCriteriaError("refused", [{ evidence: "secret output" } as never]);
  expect(Object.keys(error)).not.toContain("details");
  expect(JSON.stringify(error)).not.toContain("secret output");
  expect(error.details).toEqual({ unresolvedCriteria: [{ evidence: "secret output" }] });
});

describe("forced move", () => {
  it.each(["open", "assigned", "to_verify", "done", "closed"])("to %s is refused and changes nothing", async (status) => {
    for (const from of ["assigned", "to_verify"]) {
      const uuid = await newTask([], from);
      const before = await stored(uuid);
      expect(await forceMoveTaskToColumnAction(uuid, status)).toEqual({ success: false, error: "Invalid arguments" });
      expect(await stored(uuid)).toEqual(before);
      expect(await activities(uuid)).toBe(0);
    }
  });

  it("to in_progress still passes an unresolved dependency", async () => {
    const uuid = await newTask([], "assigned");
    await db.taskDependency.create({ data: { taskUuid: uuid, dependsOnUuid: await newTask([], "open") } });
    expect(await moveTaskToColumnAction(uuid, "in_progress", world.projectUuid)).toMatchObject({ success: false, blocked: true });
    expect(await forceMoveTaskToColumnAction(uuid, "in_progress")).toEqual({ success: true });
    expect((await stored(uuid)).status).toBe("in_progress");
    expect(await db.activity.count({ where: { targetUuid: uuid, action: "force_status_change", actorUuid: world.person.actorUuid } })).toBe(1);
  });
});
