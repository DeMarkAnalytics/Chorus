// Every call that can set a task to in_progress checks its dependencies.
// Runs the real actions, route, tools and services on an in-memory database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { eventBus } from "@/lib/event-bus";
import * as activityService from "@/services/activity.service";
import { forceUpdateTask, updateTask } from "@/services/task.service";
import { UnresolvedDependenciesError } from "@/services/unresolved-dependencies-error";
import type { AgentAuthContext } from "@/types/auth";
import { reopenTaskFromPending } from "../../pending/actions";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../[uuid]/tasks/actions";
import { updateTaskStatusAction } from "../[uuid]/tasks/[taskUuid]/actions";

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

/** A task of the admin agent with one passed criterion, which depends on one task for each given status. */
async function newTask(status: string, dependencyStatuses: string[]) {
  const base = { companyUuid: world.companyUuid, projectUuid: world.projectUuid, createdByUuid: world.person.actorUuid };
  const { uuid } = await db.task.create({ data: {
    ...base, title: "Task", status, assigneeType: "agent", assigneeUuid: admin.actorUuid,
    acceptanceCriteriaItems: { create: { description: "works", status: "passed" } },
  } });
  for (const dependencyStatus of dependencyStatuses) {
    const dependency = await db.task.create({ data: { ...base, title: `${dependencyStatus} dependency`, status: dependencyStatus } });
    await db.taskDependency.create({ data: { taskUuid: uuid, dependsOnUuid: dependency.uuid } });
  }
  return uuid;
}
const stored = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid }, include: { acceptanceCriteriaItems: true } });
const activities = (uuid: string) => db.activity.findMany({ where: { targetUuid: uuid }, orderBy: { id: "asc" } });
const comments = (uuid: string) => db.comment.count({ where: { targetUuid: uuid } });
const patch = (uuid: string, body: object) => callRoute(PATCH, { uuid }, body, "PATCH");
const tool = (name: string, input: Record<string, unknown>) => mcpTools((server) => {
  registerPublicTools(server, admin);
  registerDeveloperTools(server, admin);
  registerAdminTools(server, admin);
}).call(name, input);

const blocker = expect.objectContaining({ title: "open dependency", status: "open" });
const blockedAction = { success: false, error: "Dependencies not resolved", blocked: true, blockers: [blocker] };
type EntryPoint = { from: string; start: (uuid: string) => Promise<unknown>; refused: unknown; started: unknown; savesReport?: boolean };
const entryPoints: Record<string, EntryPoint> = {
  "task detail panel": {
    from: "assigned", start: (uuid) => updateTaskStatusAction(uuid, "in_progress"), refused: blockedAction, started: { success: true },
  },
  "Pending reopen": {
    from: "to_verify", start: async (uuid) => reopenTaskFromPending(uuid, (await stored(uuid)).updatedAt.toISOString()),
    refused: { success: false, error: "Dependencies not resolved", blockers: [blocker] }, started: { success: true },
  },
  "board drag": {
    from: "assigned", start: (uuid) => moveTaskToColumnAction(uuid, "in_progress", world.projectUuid),
    refused: blockedAction, started: { success: true },
  },
  "REST PATCH": {
    from: "assigned", start: (uuid) => patch(uuid, { status: "in_progress", title: "Task" }),
    refused: { status: 409, body: blockedAction }, started: { status: 200, body: { success: true, data: { status: "in_progress" } } },
  },
  chorus_update_task: {
    from: "assigned", start: (taskUuid) => tool("chorus_update_task", { taskUuid, status: "in_progress" }),
    refused: { isError: true, text: expect.stringMatching(/^Cannot move to in_progress: 1 dependencies not resolved\.\n\nBlockers:\n1\. "open dependency"/) },
    started: { isError: false },
  },
  chorus_report_work: {
    from: "assigned", savesReport: true,
    start: async (taskUuid) => {
      const { isError, text } = await tool("chorus_report_work", { taskUuid, report: "my report", status: "in_progress" });
      return { isError, answer: isError ? JSON.parse(text) : text };
    },
    refused: { isError: true, answer: {
      error: { code: "DEPENDENCIES_NOT_RESOLVED", message: "Dependencies not resolved", blockers: [blocker] }, reportSaved: true,
    } },
    started: { isError: false },
  },
  chorus_admin_reopen_task: {
    from: "to_verify",
    start: async (taskUuid) => {
      const { isError, text } = await tool("chorus_admin_reopen_task", { taskUuid });
      return { isError, answer: JSON.parse(text) };
    },
    refused: { isError: true, answer: { error: "blocked_by_dependencies", blockers: [blocker] } },
    started: { isError: false, answer: { status: "in_progress" } },
  },
};

describe.each(Object.entries(entryPoints))("%s", (_name, { from, start, refused, started, savesReport }) => {
  it("refuses a task with an unresolved dependency, and does not change it", async () => {
    const uuid = await newTask(from, ["done", "open"]);
    const before = await stored(uuid);
    expect(await start(uuid)).toMatchObject(refused as object);
    expect(await stored(uuid)).toEqual(before);
    expect(await comments(uuid)).toBe(savesReport ? 1 : 0);
    expect(await activities(uuid)).toMatchObject(savesReport ? [{ action: "comment_added", value: { report: "my report", statusUpdated: null } }] : []);
  });

  it.each([
    ["it has no dependencies", []],
    ["every dependency is finished", ["done", "closed"]],
  ])("starts a task when %s", async (_label, dependencies) => {
    const uuid = await newTask(from, dependencies);
    expect(await start(uuid)).toMatchObject(started as object);
    expect((await stored(uuid)).status).toBe("in_progress");
    expect(await comments(uuid)).toBe(savesReport ? 1 : 0);
  });
});

it.each(["open", "assigned", "in_progress", "to_verify"])("a dependency that is %s blocks", async (status) => {
  const uuid = await newTask("assigned", [status]);
  expect(await updateTaskStatusAction(uuid, "in_progress")).toMatchObject({ success: false, blockers: [{ status }] });
});

it.each(["open", "to_verify", "closed"])("an unresolved dependency does not stop a change to %s", async (status) => {
  const uuid = await newTask(status === "to_verify" ? "in_progress" : "assigned", ["open"]);
  expect(await updateTaskStatusAction(uuid, status)).toEqual({ success: true });
  expect((await stored(uuid)).status).toBe(status);
});

it("a refusal keeps blockers out of what the logger prints", async () => {
  const uuid = await newTask("assigned", ["open"]);
  const error = await updateTask(uuid, { status: "in_progress" }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(UnresolvedDependenciesError);
  expect((error as UnresolvedDependenciesError).blockers).toEqual([blocker]);
  expect(JSON.stringify(error)).not.toContain("dependency");
});

const forced: Record<string, { from: string; by?: "agent"; start: (uuid: string) => Promise<unknown>; started: unknown }> = {
  "board forced move": {
    from: "assigned", start: (uuid) => forceMoveTaskToColumnAction(uuid, "in_progress"), started: { success: true },
  },
  "REST force": {
    from: "assigned", start: (uuid) => patch(uuid, { status: "in_progress", force: true }), started: { status: 200 },
  },
  "MCP forced reopen": {
    from: "to_verify", by: "agent", start: (taskUuid) => tool("chorus_admin_reopen_task", { taskUuid, force: true }), started: { isError: false },
  },
};

describe.each(Object.entries(forced))("%s", (_name, { from, by, start, started }) => {
  const published = vi.fn();
  beforeEach(() => { published.mockClear(); eventBus.on("activity", published); });
  afterEach(() => { eventBus.off("activity", published); });
  const forceEvents = () => published.mock.calls.filter(([event]) => event.action === "force_status_change");
  const forcedChanges = async (uuid: string) => (await activities(uuid))
    .filter((activity) => activity.action === "force_status_change")
    .map((activity) => JSON.parse(activity.value as string));

  it("starts a blocked task and stores the blockers it skipped", async () => {
    const uuid = await newTask(from, ["done", "open", "assigned"]);
    const answer = await start(uuid);
    expect(answer).toMatchObject(started as object);
    expect(JSON.stringify(answer)).not.toContain("blockers");
    expect((await stored(uuid)).status).toBe("in_progress");
    expect(await forcedChanges(uuid)).toEqual([{ from, to: "in_progress", blockers: [
      expect.objectContaining({ title: "open dependency", projectUuid: world.projectUuid }),
      expect.objectContaining({ title: "assigned dependency", projectUuid: world.projectUuid }),
    ] }]);
    const actor = by === "agent" ? { actorType: "agent", actorUuid: admin.actorUuid } : { actorType: "user", actorUuid: world.person.actorUuid };
    expect((await activities(uuid)).find((activity) => activity.action === "force_status_change")).toMatchObject(actor);
    expect(forceEvents()).toEqual([[expect.objectContaining({ targetUuid: uuid, ...actor })]]);
  });

  it("starts a task that nothing blocks", async () => {
    const uuid = await newTask(from, ["done"]);
    expect(await start(uuid)).toMatchObject(started as object);
    expect((await stored(uuid)).status).toBe("in_progress");
    expect(await forcedChanges(uuid)).toEqual([{ from, to: "in_progress" }]);
  });

  it("does not start a task when its record can't be saved", async () => {
    const uuid = await newTask(from, ["open"]);
    const before = await stored(uuid);
    const save = vi.spyOn(activityService, "createActivityInTx").mockRejectedValueOnce(new Error("not saved"));
    const answer = await start(uuid).catch(() => "failed");
    expect(save).toHaveBeenCalledOnce();
    save.mockRestore();
    expect(answer).not.toMatchObject(started as object);
    expect(await stored(uuid)).toEqual(before);
    expect(await activities(uuid)).toEqual([]);
    expect(forceEvents()).toEqual([]);
  });
});

it("a forced start that is refused for another reason records nothing", async () => {
  const uuid = await newTask("assigned", ["open"]);
  await expect(forceUpdateTask(uuid, { status: "in_progress" }, { actorType: "user", actorUuid: world.person.actorUuid, auth: world.person }, "open"))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect((await stored(uuid)).status).toBe("assigned");
  expect(await activities(uuid)).toEqual([]);
});

it("REST force from an agent is still refused", async () => {
  state.auth = admin;
  const uuid = await newTask("assigned", ["open"]);
  expect(await patch(uuid, { status: "in_progress", force: true })).toMatchObject({ status: 409, body: blockedAction });
  expect((await stored(uuid)).status).toBe("assigned");
});
