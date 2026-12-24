/**
 * Where assigned work runs (instance ID, host, folder), as each viewer sees it through the server actions, REST
 * routes and MCP tools that return tasks, ideas or activity. Runs the real services on an in-memory database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import { createMcpServer } from "@/mcp/server";
import { activitiesForViewer, assigneeForViewer, loadAssigneeInstances } from "@/services/assignee-access.service";
import { listActivitiesWithActorNames } from "@/services/activity.service";
import { assignIdea, claimIdea, getIdea, listIdeas, moveIdea } from "@/services/idea.service";
import { getGroupDashboard } from "@/services/project-group.service";
import { claimTask, getTask, listTasks } from "@/services/task.service";
import * as board from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import * as taskActions from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { getTaskActivitiesAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/activity-actions";
import { fetchIdeasAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import * as ideaActions from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { getIdeaActivitiesAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/activity-actions";
import * as panels from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions";
import { GET as getTaskRoute, PATCH as patchTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { GET as listTasksRoute } from "@/app/api/projects/[uuid]/tasks/route";
import { GET as getIdeaRoute, PATCH as patchIdeaRoute } from "@/app/api/ideas/[uuid]/route";
import { GET as listIdeasRoute } from "@/app/api/projects/[uuid]/ideas/route";
import { GET as movePreviewRoute } from "@/app/api/ideas/[uuid]/move/preview/route";
import { POST as claimTaskRoute } from "@/app/api/tasks/[uuid]/claim/route";
import { POST as claimIdeaRoute } from "@/app/api/ideas/[uuid]/claim/route";
import { PATCH as parentRoute } from "@/app/api/ideas/[uuid]/parent/route";
import { GET as activityRoute } from "@/app/api/projects/[uuid]/activity/route";
import { GET as statsRoute } from "@/app/api/projects/[uuid]/stats/route";

const HOST = "host-of-runner";
const FOLDER = "/folder/of/runner";
let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let owner: UserAuthContext;
let member: UserAuthContext;
let admin: UserAuthContext;
let runner: AgentAuthContext;
let sibling: AgentAuthContext;
let stranger: AgentAuthContext;
let instance: string;

type World = { group: string; project: string; closed: string; idea: string; task: string; blocker: string; proposal: string };
let world: World;

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  companyUuid = (await db.company.create({ data: { name: "assignees" } })).uuid;
  const user = async (name: string): Promise<UserAuthContext> => ({
    type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: name } })).uuid,
  });
  // The first user of a company is an automatic admin of some projects, so no viewer is the first.
  await user("first");
  owner = await user("owner");
  member = await user("member");
  admin = { ...(await user("admin")), workspaceAdmin: true };
  const agent = async (name: string, ownerUuid: string): Promise<AgentAuthContext> => {
    const roles: AgentAuthContext["roles"] = ["admin_agent"];
    const { uuid } = await db.agent.create({ data: { companyUuid, name, ownerUuid, roles } });
    return { type: "agent", companyUuid, actorUuid: uuid, ownerUuid, agentName: name, roles, permissions: [...computeEffectivePermissions(roles, [])] };
  };
  runner = await agent("runner", owner.actorUuid);
  sibling = await agent("sibling", owner.actorUuid);
  stranger = await agent("stranger", member.actorUuid);
  instance = (await db.agentInstance.create({ data: { companyUuid, agentUuid: runner.actorUuid, host: HOST, cwd: FOLDER } })).uuid;
}, 60_000);
afterAll(() => stop?.());

const pin = () => ({ assigneeType: "agent_instance", assigneeUuid: instance, assignedAt: new Date(), assignedByUuid: owner.actorUuid });
const project = async (name: string, extra: object = {}) =>
  (await db.project.create({ data: { companyUuid, name, createdByUuid: owner.actorUuid, ...extra } })).uuid;
const addActivity = (targetType: string, targetUuid: string, action: string, value: unknown) => db.activity.create({
  data: { companyUuid, projectUuid: world.project, targetType, targetUuid, actorType: "user", actorUuid: owner.actorUuid, action, value: value as object },
});

/** The run target as it is stored for an assignment to a fixed folder. */
const fixedFolder = () => ({
  resolvedCwdAgentUuid: runner.actorUuid, resolvedCwdSource: "project_fixed", resolvedCwdHost: HOST, resolvedRuntimeCwd: FOLDER,
});
const assignment = () => ({ assigneeType: "agent", assigneeUuid: runner.actorUuid, instanceUuid: instance, ...fixedFolder() });

beforeEach(async () => {
  const group = (await db.projectGroup.create({ data: { companyUuid, name: "group" } })).uuid;
  const open = await project("open", { groupUuid: group });
  // The runner's owner is not a member, so work assigned to the runner cannot move there.
  const closed = await project("closed", { visibility: "private" });
  const shared = { companyUuid, projectUuid: open, createdByUuid: owner.actorUuid };
  const idea = (await db.idea.create({ data: { ...shared, title: "idea", status: "elaborated", elaborationStatus: "resolved", ...pin() } })).uuid;
  const proposal = (await db.proposal.create({ data: { ...shared, title: "proposal", status: "approved", inputType: "idea", inputUuids: [idea] } })).uuid;
  const task = (await db.task.create({ data: { ...shared, title: "task", status: "assigned", proposalUuid: proposal, ...pin() } })).uuid;
  const blocker = (await db.task.create({ data: { ...shared, title: "blocker", status: "in_progress", ...pin() } })).uuid;
  world = { group, project: open, closed, idea, task, blocker, proposal };
});

const context = <T,>(value: T) => ({ params: Promise.resolve(value) });
const request = (method = "GET", body?: unknown, query = "") =>
  new NextRequest(`http://localhost/api${query}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const json = async (response: Promise<Response>) => (await response).json();

async function callTool(auth: AuthContext, name: string, args: Record<string, unknown>) {
  const server = createMcpServer(auth as AgentAuthContext);
  const client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  try {
    const { content } = await client.callTool({ name, arguments: args });
    return (content as { text: string }[])[0].text;
  } finally {
    await client.close();
  }
}
const mcp = (name: string, args: () => Record<string, unknown>) => (auth: AuthContext) => callTool(auth, name, args());

const dependOnBlocker = () => db.taskDependency.create({ data: { taskUuid: world.task, dependsOnUuid: world.blocker } });
const storeTaskAssignment = () => addActivity("task", world.task, "assigned", assignment());
const storeIdeaAssignment = () => addActivity("idea", world.idea, "assigned", assignment());
async function storeForcedMove() {
  await dependOnBlocker();
  state.auth = owner;
  expect(await board.forceMoveTaskToColumnAction(world.task, "in_progress")).toEqual({ success: true });
}
/** Makes the caller the assignee of an unpinned task that waits for the pinned one. */
const blockedFor = async (auth: AuthContext) => {
  await dependOnBlocker();
  await db.task.update({ where: { uuid: world.task }, data: { assigneeType: auth.type, assigneeUuid: auth.actorUuid } });
};

/** `shows` is what a viewer with access gets: every detail, or only the instance ID. */
type Surface = { shows?: "id"; before?: (auth: AuthContext) => Promise<unknown>; run: (auth: AuthContext) => Promise<unknown> };
const userSurfaces: Record<string, Surface> = {
  "action: task board": { run: () => board.fetchBoardTasksAction(world.project, null) },
  "action: task list": { run: () => board.fetchTasksAction(world.project) },
  "action: task panel": { run: () => panels.getTaskAction(world.task) },
  "action: idea tasks": {
    before: () => db.task.update({ where: { uuid: world.task }, data: { ideaUuid: world.idea, proposalUuid: null } }),
    run: () => panels.getTasksForIdeaAction(world.project, world.idea),
  },
  "action: proposal tasks": { run: () => panels.getTasksForProposalAction(world.project, world.proposal) },
  "action: blocked task move": { shows: "id", before: blockedFor, run: () => board.moveTaskToColumnAction(world.task, "in_progress", world.project) },
  "action: task activity": { before: storeTaskAssignment, run: () => getTaskActivitiesAction(world.task) },
  "action: forced move activity": { shows: "id", before: storeForcedMove, run: () => getTaskActivitiesAction(world.task) },
  "action: idea list": { run: () => fetchIdeasAction(world.project) },
  "action: idea panel": { run: () => panels.getIdeaAction(world.idea) },
  "action: idea parent": { run: () => panels.setIdeaParentAction(world.idea, null) },
  "action: idea activity": { before: storeIdeaAssignment, run: () => getIdeaActivitiesAction(world.idea) },
  "REST: task": { run: () => json(getTaskRoute(request(), context({ uuid: world.task }))) },
  "REST: task update": { run: () => json(patchTaskRoute(request("PATCH", { title: "new title" }), context({ uuid: world.task }))) },
  "REST: task list": { run: () => json(listTasksRoute(request(), context({ uuid: world.project }))) },
  "REST: idea": { run: () => json(getIdeaRoute(request(), context({ uuid: world.idea }))) },
  "REST: idea update": { run: () => json(patchIdeaRoute(request("PATCH", { title: "new title" }), context({ uuid: world.idea }))) },
  "REST: idea parent": { run: () => json(parentRoute(request("PATCH", { parentUuid: null }), context({ uuid: world.idea }))) },
  "REST: idea list": { run: () => json(listIdeasRoute(request(), context({ uuid: world.project }))) },
  "REST: activity": {
    before: async () => { await storeTaskAssignment(); await storeIdeaAssignment(); },
    run: () => json(activityRoute(request(), context({ uuid: world.project }))),
  },
  "REST: stats": { before: storeTaskAssignment, run: () => json(statsRoute(request(), context({ uuid: world.project }))) },
};
const sharedSurfaces: Record<string, Surface> = {
  "service: activity page": {
    before: storeTaskAssignment,
    run: (auth) => listActivitiesWithActorNames({ companyUuid, projectUuid: world.project, viewer: auth, skip: 0, take: 20 }),
  },
  "service: group dashboard": { before: storeIdeaAssignment, run: (auth) => getGroupDashboard(companyUuid, world.group, auth) },
};
const agentSurfaces: Record<string, Surface> = {
  "MCP: chorus_get_task": { run: mcp("chorus_get_task", () => ({ taskUuid: world.task })) },
  "MCP: chorus_get_idea": { run: mcp("chorus_get_idea", () => ({ ideaUuid: world.idea })) },
  "MCP: chorus_get_activity": {
    before: async () => { await storeTaskAssignment(); await storeIdeaAssignment(); },
    run: mcp("chorus_get_activity", () => ({ projectUuid: world.project })),
  },
};

const unescape = (value: unknown) => JSON.stringify(value).replaceAll("\\", "");
const secrets = () => [instance, HOST, FOLDER];
async function answer({ before, run }: Surface, auth: AuthContext) {
  await before?.(auth);
  state.auth = auth;
  return unescape(await run(auth));
}

const cases = [
  ...Object.entries({ ...userSurfaces, ...sharedSurfaces }).map(([name, surface]) =>
    ({ name, surface, outsider: () => member, insiders: { owner: () => owner, "workspace admin": () => admin } })),
  ...Object.entries({ ...agentSurfaces, ...sharedSurfaces }).map(([name, surface]) =>
    ({ name: `${name} (agent)`, surface, outsider: () => stranger, insiders: { "the agent": () => runner, "same-owner agent": () => sibling } })),
] satisfies { name: string; surface: Surface; outsider: () => AuthContext; insiders: Record<string, () => AuthContext> }[];

describe.each(cases)("$name", ({ surface, outsider, insiders }) => {
  it("names the agent and gives no run details to a viewer who may not manage it", async () => {
    const text = await answer(surface, outsider());
    for (const secret of [...secrets(), "agent_instance", "instanceUuid", "resolvedCwd", "resolvedRuntimeCwd"]) expect(text).not.toContain(secret);
    expect(text).toContain(runner.actorUuid);
    expect(text).not.toContain("undefined");
  });

  it.each(Object.entries(insiders))("gives the details to %s", async (_label, viewer) => {
    const text = await answer(surface, viewer());
    for (const detail of surface.shows === "id" ? [instance] : secrets()) expect(text).toContain(detail);
  });
});

it.each([["chorus_list_tasks", "task"], ["chorus_get_unblocked_tasks", "task"], ["chorus_get_ideas", "idea"]])(
  "%s lists work without its assignee", async (name, title) => {
    for (const auth of [runner, stranger]) {
      const text = await callTool(auth, name, { projectUuid: world.project });
      expect(text).toContain(`"title": "${title}"`);
      for (const detail of [...secrets(), "assignee"]) expect(text).not.toContain(detail);
    }
  },
);

describe("the exact answers", () => {
  const plain = () => ({ type: "agent", uuid: runner.actorUuid, name: "runner" });
  const full = () => ({ type: "agent_instance", uuid: instance, name: "runner", instance: { agentUuid: runner.actorUuid, host: HOST, cwd: FOLDER } });

  it.each([
    ["task", () => getTask(companyUuid, world.task, member), () => getTask(companyUuid, world.task, owner)],
    ["idea", () => getIdea(companyUuid, world.idea, member), () => getIdea(companyUuid, world.idea, owner)],
  ])("a pinned %s looks like a plain assignment to its agent", async (_label, hidden, shown) => {
    const seen = (await hidden())!.assignee!;
    expect(seen).toMatchObject(plain());
    expect(seen).not.toHaveProperty("instance");
    const everything = (await shown())!.assignee!;
    expect(everything).toMatchObject(full());
    // Everything but the pin is the same: name, avatar, time and who assigned it.
    expect({ ...seen, type: 0, uuid: 0 }).toEqual({ ...everything, type: 0, uuid: 0, instance: undefined });
  });

  it("leaves a plain agent, a person and unassigned work as they were", async () => {
    for (const assignee of [{ assigneeType: "agent", assigneeUuid: runner.actorUuid }, { assigneeType: "user", assigneeUuid: owner.actorUuid }, { assigneeType: null, assigneeUuid: null }]) {
      await db.task.update({ where: { uuid: world.task }, data: assignee });
      const seen = (await getTask(companyUuid, world.task, member))!.assignee;
      expect(seen).toEqual((await getTask(companyUuid, world.task, owner))!.assignee);
      expect(seen?.type ?? null).toBe(assignee.assigneeType);
    }
  });

  it("gives a claim or assignment answer without a viewer in the plain form", async () => {
    const pinned = { companyUuid, assigneeType: "agent", assigneeUuid: runner.actorUuid, instanceUuid: instance };
    const unassign = { assigneeType: null, assigneeUuid: null, status: "open" };
    const reset = async () => {
      await db.task.update({ where: { uuid: world.task }, data: unassign });
      await db.idea.update({ where: { uuid: world.idea }, data: { ...unassign, elaborationStatus: null } });
    };
    const writes = [
      (viewer?: AuthContext) => claimTask({ ...pinned, taskUuid: world.task, viewer }),
      (viewer?: AuthContext) => claimIdea({ ...pinned, ideaUuid: world.idea, viewer }),
      (viewer?: AuthContext) => assignIdea({ ...pinned, ideaUuid: world.idea, viewer }),
    ];
    for (const write of writes) {
      for (const viewer of [undefined, member]) {
        await reset();
        const { assignee } = await write(viewer);
        expect(assignee).toMatchObject(plain());
        expect(JSON.stringify(assignee)).not.toContain(HOST);
      }
      await reset();
      expect((await write(owner)).assignee).toMatchObject(full());
    }
  });

  it("gives the details back to an owner who pins or moves the work", async () => {
    const body = { agentUuid: runner.actorUuid, instanceUuid: instance };
    await db.task.update({ where: { uuid: world.task }, data: { status: "open", assigneeType: null, assigneeUuid: null } });
    await db.idea.update({ where: { uuid: world.idea }, data: { status: "open", elaborationStatus: null, assigneeType: null, assigneeUuid: null } });
    state.auth = owner;
    expect((await json(claimTaskRoute(request("POST", body), context({ uuid: world.task })))).data.assignee).toMatchObject(full());
    expect((await json(claimIdeaRoute(request("POST", body), context({ uuid: world.idea })))).data.assignee).toMatchObject(full());
    const assigned = await callTool(sibling, "chorus_pm_assign_idea", { ideaUuid: world.idea, assigneeType: "agent", assigneeUuid: runner.actorUuid, instanceUuid: instance });
    expect(JSON.parse(assigned).assignee).toMatchObject({ type: "agent_instance", uuid: instance });
    const target = await project("target");
    expect((await moveIdea(companyUuid, world.idea, target, owner.actorUuid, "user", owner)).assignee).toMatchObject(full());
    expect((await moveIdea(companyUuid, world.idea, world.project, member.actorUuid, "user", member)).assignee).toMatchObject(plain());
  });
});

describe("move preview", () => {
  const preview = async (auth: AuthContext) => {
    state.auth = auth;
    const query = `?targetProjectUuid=${world.closed}`;
    return (await json(movePreviewRoute(request("GET", undefined, query), context({ uuid: world.idea })))).data.blockedAssignees;
  };

  it("lists a pinned assignee who cannot use the target under the agent", async () => {
    for (const { actorUuid: userUuid } of [member, admin]) {
      await db.projectMember.create({ data: { companyUuid, projectUuid: world.closed, userUuid, role: "admin" } });
    }
    const blocked = await preview(member);
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ assigneeType: "agent", assigneeUuid: runner.actorUuid });
    expect(blocked[0].entities.map((entity: { uuid: string }) => entity.uuid).sort()).toEqual([world.idea, world.task].sort());
    expect(JSON.stringify(blocked)).not.toContain(instance);
    expect(await preview(admin)).toMatchObject([{ assigneeType: "agent_instance", assigneeUuid: instance }]);
  });
});

describe("a refused move from the panel", () => {
  it("names the instance only for a viewer who may see it", async () => {
    for (const { actorUuid: userUuid } of [member, admin]) {
      await db.projectMember.create({ data: { companyUuid, projectUuid: world.closed, userUuid, role: "admin" } });
    }
    const refused = async (auth: AuthContext) => {
      state.auth = auth;
      return panels.moveIdeaAction(world.idea, world.closed);
    };
    expect(await refused(member)).toMatchObject({ success: false, blockedAssignees: [{ assigneeType: "agent", assigneeUuid: runner.actorUuid }] });
    expect(await refused(admin)).toMatchObject({ success: false, blockedAssignees: [{ assigneeType: "agent_instance", assigneeUuid: instance }] });
  });
});

describe("reassigning", () => {
  it("still works for a member who may not manage the current agent", async () => {
    state.auth = member;
    expect(await taskActions.claimTaskToAgentAction(world.task, stranger.actorUuid)).toEqual({ success: true });
    expect(await db.task.findUnique({ where: { uuid: world.task } })).toMatchObject({ assigneeType: "agent", assigneeUuid: stranger.actorUuid });
    expect(await ideaActions.claimIdeaToAgentAction(world.idea, stranger.actorUuid)).toEqual({ success: true });
    expect(await db.idea.findUnique({ where: { uuid: world.idea } })).toMatchObject({ assigneeType: "agent", assigneeUuid: stranger.actorUuid });
  });

  it("works for that member's agent through MCP", async () => {
    expect(await callTool(stranger, "chorus_pm_assign_task", { taskUuid: world.task, agentUuid: stranger.actorUuid })).not.toContain(instance);
    expect(await db.task.findUnique({ where: { uuid: world.task } })).toMatchObject({ assigneeType: "agent", assigneeUuid: stranger.actorUuid });
  });
});

describe("stored activity", () => {
  const read = async (viewer: AuthContext, value: unknown) =>
    (await activitiesForViewer(viewer, [world.project], [{ action: "assigned", value }]))[0].value;
  const temporary = () => ({ temporaryAgentUuid: runner.actorUuid, temporaryHost: HOST, temporaryRuntimeCwd: FOLDER });

  it.each<[string, () => Record<string, unknown>, () => unknown]>([
    ["an assignment", assignment, () => ({ assigneeType: "agent", assigneeUuid: runner.actorUuid })],
    ["a pinned assignee", () => ({ assigneeType: "agent_instance", assigneeUuid: instance, note: "n" }), () => ({ assigneeType: "agent", assigneeUuid: runner.actorUuid, note: "n" })],
    ["an older assignment", () => ({ assigneeType: "agent", assigneeUuid: runner.actorUuid, targetHost: HOST, targetCwd: FOLDER }), () => ({ assigneeType: "agent", assigneeUuid: runner.actorUuid })],
    ["a temporary folder", () => ({ agentUuid: runner.actorUuid, ...temporary() }), () => ({ agentUuid: runner.actorUuid })],
    ["a fixed folder without its agent", () => ({ resolvedCwdAgentInstanceUuid: instance, resolvedRuntimeCwd: FOLDER }), () => ({})],
  ])("hides %s from others and keeps it for the owner", async (_label, stored, hidden) => {
    const value = stored();
    expect(await read(member, value)).toEqual(hidden());
    expect(await read(stranger, value)).toEqual(hidden());
    for (const viewer of [owner, admin, runner, sibling]) expect(await read(viewer, value)).toEqual(value);
    // Some activities store their value as text.
    expect(JSON.parse(await read(member, JSON.stringify(value)) as string)).toEqual(hidden());
    expect(await read(owner, JSON.stringify(value))).toBe(JSON.stringify(value));
  });

  it("hides a target when any agent it names is out of reach, or when it names none", async () => {
    const mixed = { assigneeType: "agent", assigneeUuid: stranger.actorUuid, instanceUuid: instance };
    expect(await read(member, mixed)).toEqual({ assigneeType: "agent", assigneeUuid: stranger.actorUuid });
    expect(await read(owner, mixed)).toEqual({ assigneeType: "agent", assigneeUuid: stranger.actorUuid });
    expect(await read(admin, mixed)).toEqual(mixed);
    expect(await read(admin, { temporaryHost: HOST, temporaryRuntimeCwd: FOLDER, from: "a" })).toEqual({ from: "a" });
  });

  it("keeps the name of a stored blocker whose agent was deleted, without its instance", async () => {
    const gone = "00000000-0000-4000-8000-000000000000";
    const stored = (assignee: object) => ({ from: "assigned", to: "in_progress", blockers: [{ uuid: world.blocker, projectUuid: world.project, title: "blocker", assignee }] });
    for (const viewer of [owner, member]) {
      const [{ value }] = await activitiesForViewer(viewer, [world.project], [
        { action: "force_status_change", value: stored({ type: "agent_instance", uuid: gone, name: "gone agent" }) },
      ]);
      expect((value as { blockers: unknown[] }).blockers).toMatchObject([{ title: "blocker", assignee: { type: "agent", uuid: null, name: "gone agent" } }]);
      expect(JSON.stringify(value)).not.toContain(gone);
    }
  });

  it("leaves values without a run target untouched", async () => {
    const values = [null, "text", 3, ["a"], { from: "open", to: "assigned" }, { assigneeType: "user", assigneeUuid: owner.actorUuid }];
    for (const value of values) expect(await read(member, value)).toEqual(value);
  });

  it("does not change what is stored", async () => {
    const { uuid } = await storeTaskAssignment();
    state.auth = member;
    await getTaskActivitiesAction(world.task);
    expect((await db.activity.findUniqueOrThrow({ where: { uuid } })).value).toEqual(assignment());
  });
});

describe("queries", () => {
  it("checks access once for a list, and not at all without pinned work", async () => {
    const agents = vi.fn(db.agent.findMany.bind(db.agent));
    const instances = vi.fn(db.agentInstance.findMany.bind(db.agentInstance));
    const counted = { agent: { findMany: agents }, agentInstance: { findMany: instances } } as unknown as Parameters<typeof loadAssigneeInstances>[3];
    await loadAssigneeInstances(companyUuid, member, Array.from({ length: 50 }, pin), counted);
    expect([instances.mock.calls.length, agents.mock.calls.length]).toEqual([1, 1]);
    await loadAssigneeInstances(companyUuid, member, [{ assigneeType: "agent", assigneeUuid: runner.actorUuid }], counted);
    expect([instances.mock.calls.length, agents.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([
    ["tasks", () => listTasks({ companyUuid, projectUuid: world.project, skip: 0, take: 20, viewer: member })],
    ["ideas", () => listIdeas({ companyUuid, projectUuid: world.project, skip: 0, take: 20, viewer: member })],
  ])("uses as many instance queries for one of the %s as for several", async (_label, list) => {
    const findMany = vi.fn(db.agentInstance.findMany.bind(db.agentInstance));
    const findFirst = vi.fn(db.agentInstance.findFirst.bind(db.agentInstance));
    state.db = new Proxy(db, { get: (target, key) => (key === "agentInstance" ? { findMany, findFirst } : Reflect.get(target, key)) });
    const count = async () => {
      findMany.mockClear();
      findFirst.mockClear();
      await list();
      return findMany.mock.calls.length + findFirst.mock.calls.length;
    };
    try {
      const before = await count();
      const more = { companyUuid, projectUuid: world.project, createdByUuid: owner.actorUuid, title: "more", ...pin() };
      await db.task.createMany({ data: [more, more, more] });
      await db.idea.createMany({ data: [more, more, more] });
      expect(await count()).toBe(before);
    } finally {
      state.db = db;
    }
  });

  it("returns no assignee for an instance it cannot find", async () => {
    expect(assigneeForViewer({ type: "agent_instance", uuid: instance }, new Map())).toBeNull();
  });

  it("does not find an instance of another company", async () => {
    const other = (await db.company.create({ data: { name: "other" } })).uuid;
    expect((await loadAssigneeInstances(other, { ...admin, companyUuid: other }, [pin()])).size).toBe(0);
  });
});
