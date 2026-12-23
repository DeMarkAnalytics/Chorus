/**
 * What a viewer sees of a linked task in a project they cannot access, through the server actions, REST routes
 * and MCP tools that return linked tasks. Runs the real services on an in-memory database.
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
import { visibleLinkProjects } from "@/services/task-link-access.service";
import { getGroupDashboard } from "@/services/project-group.service";
import { createTask, getUnblockedTasks } from "@/services/task.service";
import * as board from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { updateTaskStatusAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { reopenTaskFromPending } from "@/app/(dashboard)/pending/actions";
import * as dependencies from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/dependency-actions";
import { getTaskActivitiesAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/activity-actions";
import * as panels from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions";
import { GET as getTaskRoute, PATCH as patchTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { GET as getLinksRoute } from "@/app/api/tasks/[uuid]/dependencies/route";
import { GET as listRoute } from "@/app/api/projects/[uuid]/tasks/route";
import { GET as graphRoute } from "@/app/api/projects/[uuid]/tasks/dependencies/route";
import { GET as activityRoute } from "@/app/api/projects/[uuid]/activity/route";
import { GET as statsRoute } from "@/app/api/projects/[uuid]/stats/route";

const HIDDEN = { hidden: true };
let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let groupUuid: string;
let open: string;
let insider: UserAuthContext;
let outsider: UserAuthContext;
let insiderAgent: AgentAuthContext;
let outsiderAgent: AgentAuthContext;
let secretAssignee: string;
let secretSession: string;

type World = { secret: string; ideaUuid: string; task: string; local: string; upstream: string; downstream: string };
let world: World;
let proposalUuid: string;

const newTask = async (projectUuid: string, title: string, extra: object = {}) =>
  (await db.task.create({ data: { companyUuid, projectUuid, title, createdByUuid: insider.actorUuid, ...extra } })).uuid;
const link = (taskUuid: string, dependsOnUuid: string) => db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  companyUuid = (await db.company.create({ data: { name: "links" } })).uuid;
  const user = async (name: string): Promise<UserAuthContext> => ({
    type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: name } })).uuid,
  });
  // The first user of a company is an automatic admin of some projects, so neither viewer is the first.
  await user("first");
  insider = await user("insider");
  outsider = await user("outsider");
  const agent = async (name: string, ownerUuid: string): Promise<AgentAuthContext> => {
    const roles: AgentAuthContext["roles"] = ["admin_agent"];
    const { uuid } = await db.agent.create({ data: { companyUuid, name, ownerUuid, roles } });
    return { type: "agent", companyUuid, actorUuid: uuid, ownerUuid, agentName: name, roles, permissions: [...computeEffectivePermissions(roles, [])] };
  };
  insiderAgent = await agent("insider agent", insider.actorUuid);
  outsiderAgent = await agent("outsider agent", outsider.actorUuid);
  secretAssignee = (await agent("secret assignee", insider.actorUuid)).actorUuid;
  secretSession = (await db.agentSession.create({ data: { companyUuid, agentUuid: secretAssignee, name: "secret session" } })).uuid;
}, 60_000);
afterAll(() => stop?.());

// `task` is in the open project. `upstream` and `downstream` are in a private one that only the insider can see.
beforeEach(async () => {
  groupUuid = (await db.projectGroup.create({ data: { companyUuid, name: "group" } })).uuid;
  open = (await db.project.create({ data: { companyUuid, name: "open", groupUuid, createdByUuid: insider.actorUuid } })).uuid;
  const secret = (await db.project.create({ data: { companyUuid, name: "secret project", visibility: "private", createdByUuid: insider.actorUuid } })).uuid;
  await db.projectMember.create({ data: { companyUuid, projectUuid: secret, userUuid: insider.actorUuid, role: "admin" } });
  const ideaUuid = (await db.idea.create({ data: { companyUuid, projectUuid: open, title: "idea", createdByUuid: insider.actorUuid } })).uuid;
  const task = await newTask(open, "task", { ideaUuid });
  const local = await newTask(open, "local blocker");
  const upstream = await newTask(secret, "secret upstream", { status: "in_progress", assigneeType: "agent", assigneeUuid: secretAssignee });
  const downstream = await newTask(secret, "secret downstream", { status: "assigned" });
  await db.sessionTaskCheckin.create({ data: { sessionUuid: secretSession, taskUuid: upstream } });
  await link(task, upstream);
  await link(task, local);
  await link(downstream, task);
  world = { secret, ideaUuid, task, local, upstream, downstream };
});

const context = <T,>(value: T) => ({ params: Promise.resolve(value) });
const request = (method = "GET", body?: unknown) =>
  new NextRequest("http://localhost/api", { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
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

/** Stores a forced move, with the blockers it skipped. */
async function forceAs(viewer: AuthContext) {
  state.auth = viewer;
  await db.task.update({ where: { uuid: world.task }, data: { status: "assigned" } });
  const response = await json(patchTaskRoute(request("PATCH", { status: "in_progress", force: true }), context({ uuid: world.task })));
  expect(response).toMatchObject({ success: true, data: { status: "in_progress" } });
  return response;
}
const forceAsInsider = () => forceAs(insider);
async function storedMove(viewer: AuthContext) {
  state.auth = viewer;
  const { activities } = await getTaskActivitiesAction(world.task);
  const { value } = activities.find((a) => a.action === "force_status_change")!;
  return typeof value === "string" ? JSON.parse(value) : value;
}
const assignTo = (auth: AuthContext, status = "assigned") => db.task.update({
  where: { uuid: world.task }, data: { status, assigneeType: "agent", assigneeUuid: auth.actorUuid },
});

type Surface = { agent?: boolean; before?: (auth: AuthContext) => Promise<unknown>; run: (auth: AuthContext) => Promise<unknown>; links: number };
// `links` is how many linked tasks in the private project each answer carries.
const surfaces: Record<string, Surface> = {
  "action: board": { links: 2, run: () => board.fetchBoardTasksAction(open, null) },
  "action: list": { links: 2, run: () => board.fetchTasksAction(open) },
  "action: move": { links: 1, before: (auth) => assignTo(auth), run: () => board.moveTaskToColumnAction(world.task, "in_progress", open) },
  "action: panel start": { links: 1, before: (auth) => assignTo(auth), run: () => updateTaskStatusAction(world.task, "in_progress") },
  "action: Pending reopen": {
    links: 1, before: (auth) => assignTo(auth, "to_verify"),
    run: async () => reopenTaskFromPending(world.task, (await db.task.findUniqueOrThrow({ where: { uuid: world.task } })).updatedAt.toISOString()),
  },
  "action: graph": { links: 1, run: () => board.getProjectDependenciesAction(open) },
  "action: dependencies": { links: 2, run: () => dependencies.getTaskDependenciesAction(world.task) },
  "action: panel task": { links: 2, run: () => panels.getTaskAction(world.task) },
  "action: idea tasks": { links: 2, run: () => panels.getTasksForIdeaAction(open, world.ideaUuid) },
  "action: proposal tasks": {
    links: 2,
    before: async () => {
      const proposal = await db.proposal.create({ data: { companyUuid, projectUuid: open, title: "proposal", inputType: "idea", inputUuids: [], createdByUuid: insider.actorUuid } });
      proposalUuid = proposal.uuid;
      await db.task.update({ where: { uuid: world.task }, data: { proposalUuid, ideaUuid: null } });
    },
    run: () => panels.getTasksForProposalAction(open, proposalUuid),
  },
  "action: task activity": { links: 1, before: forceAsInsider, run: () => getTaskActivitiesAction(world.task) },
  "REST: task": { links: 2, run: () => json(getTaskRoute(request(), context({ uuid: world.task }))) },
  "REST: move": {
    links: 1, before: (auth) => assignTo(auth),
    run: () => json(patchTaskRoute(request("PATCH", { status: "in_progress" }), context({ uuid: world.task }))),
  },
  "REST: dependencies": { links: 2, run: () => json(getLinksRoute(request(), context({ uuid: world.task }))) },
  "REST: list": { links: 2, run: () => json(listRoute(request(), context({ uuid: open }))) },
  "REST: graph": { links: 1, run: () => json(graphRoute(request(), context({ uuid: open }))) },
  "REST: activity": { links: 1, before: forceAsInsider, run: () => json(activityRoute(request(), context({ uuid: open }))) },
  "REST: stats": { links: 1, before: forceAsInsider, run: () => json(statsRoute(request(), context({ uuid: open }))) },
  "service: group dashboard": { links: 1, before: forceAsInsider, run: (auth) => getGroupDashboard(companyUuid, groupUuid, auth) },
  "MCP: get task": { agent: true, links: 2, run: (auth) => callTool(auth, "chorus_get_task", { taskUuid: world.task }) },
  "MCP: claim": { agent: true, links: 2, run: (auth) => callTool(auth, "chorus_claim_task", { taskUuid: world.task }) },
  "MCP: assign": {
    agent: true, links: 2, run: (auth) => callTool(auth, "chorus_pm_assign_task", { taskUuid: world.task, agentUuid: auth.actorUuid }),
  },
  "MCP: reopen": {
    agent: true, links: 1, before: (auth) => assignTo(auth, "to_verify"),
    run: (auth) => callTool(auth, "chorus_admin_reopen_task", { taskUuid: world.task }),
  },
  "MCP: report work": {
    agent: true, links: 1, before: (auth) => assignTo(auth),
    run: (auth) => callTool(auth, "chorus_report_work", { taskUuid: world.task, report: "report", status: "in_progress" }),
  },
  "MCP: activity": { agent: true, links: 1, before: forceAsInsider, run: (auth) => callTool(auth, "chorus_get_activity", { projectUuid: open }) },
};
const unescape = (value: unknown) => JSON.stringify(value).replaceAll("\\", "");
const secrets = () => [world.secret, world.upstream, world.downstream, secretAssignee, secretSession, "secret"];

describe.each(Object.entries(surfaces))("%s", (_name, { agent, before, run, links }) => {
  const answer = async (user: AuthContext, asAgent: AuthContext) => {
    const auth = agent ? asAgent : user;
    await before?.(auth);
    state.auth = auth;
    return unescape(await run(auth));
  };

  it("gives a viewer without access a placeholder and no details", async () => {
    const text = await answer(outsider, outsiderAgent);
    for (const secret of secrets()) expect(text).not.toContain(secret);
    expect(text.match(/"hidden": ?true/g)).toHaveLength(links);
    expect(text).toContain(world.local);
    expect(text).not.toContain("undefined");
  });

  it("gives a viewer with access the details and no placeholder", async () => {
    const text = await answer(insider, insiderAgent);
    expect(text).toContain(world.upstream);
    if (links === 2) expect(text).toContain(world.downstream);
    expect(text).not.toContain(world.secret);
    expect(text).not.toContain('"hidden"');
  });
});

describe("the exact answers", () => {
  const blocker = () => ({
    uuid: world.upstream, title: "secret upstream", status: "in_progress",
    assignee: expect.objectContaining({ type: "agent", uuid: secretAssignee, name: "secret assignee" }),
    sessionCheckin: { sessionUuid: secretSession, sessionName: "secret session" },
  });
  const localBlocker = () => ({ uuid: world.local, title: "local blocker", status: "open", assignee: null, sessionCheckin: null });

  it("keeps both directions and their order", async () => {
    state.auth = outsider;
    expect(await dependencies.getTaskDependenciesAction(world.task)).toEqual({
      dependsOn: [HIDDEN, { uuid: world.local, title: "local blocker", status: "open" }], dependedBy: [HIDDEN],
    });
    state.auth = insider;
    expect(await dependencies.getTaskDependenciesAction(world.task)).toEqual({
      dependsOn: [{ uuid: world.upstream, title: "secret upstream", status: "in_progress" }, { uuid: world.local, title: "local blocker", status: "open" }],
      dependedBy: [{ uuid: world.downstream, title: "secret downstream", status: "assigned" }],
    });
  });

  it("refuses a move for a hidden blocker alone, and a forced move still works", async () => {
    await db.task.update({ where: { uuid: world.local }, data: { status: "done" } });
    state.auth = outsider;
    expect(await board.moveTaskToColumnAction(world.task, "in_progress", open))
      .toEqual({ success: false, error: "Dependencies not resolved", blocked: true, blockers: [HIDDEN] });
    expect(await db.task.findUnique({ where: { uuid: world.task } })).toMatchObject({ status: "open" });
    expect(await getUnblockedTasks({ companyUuid, projectUuid: open, viewer: outsider })).toMatchObject({ total: 0 });
    expect(await board.forceMoveTaskToColumnAction(world.task, "in_progress")).toEqual({ success: true });
  });

  it("allows the move once the hidden blocker is finished", async () => {
    await db.task.updateMany({ where: { uuid: { in: [world.local, world.upstream] } }, data: { status: "done" } });
    state.auth = outsider;
    const unblocked = await getUnblockedTasks({ companyUuid, projectUuid: open, viewer: outsider });
    expect(unblocked.tasks).toMatchObject([{ uuid: world.task, dependsOn: [HIDDEN, { uuid: world.local }], dependedBy: [HIDDEN] }]);
    expect(await board.moveTaskToColumnAction(world.task, "in_progress", open)).toEqual({ success: true });
  });

  it("returns the full blockers to a viewer with access", async () => {
    state.auth = insider;
    expect(await board.moveTaskToColumnAction(world.task, "in_progress", open))
      .toEqual({ success: false, error: "Dependencies not resolved", blocked: true, blockers: [blocker(), localBlocker()] });
  });

  it("names a hidden blocker neutrally in the MCP refusal", async () => {
    await assignTo(outsiderAgent);
    const refusal = await callTool(outsiderAgent, "chorus_update_task", { taskUuid: world.task, status: "in_progress" });
    expect(refusal).toContain("2 dependencies not resolved");
    expect(refusal).toContain("1. A task in a project you can't access\n2. \"local blocker\" (status: open");
    for (const secret of secrets()) expect(refusal).not.toContain(secret);
    await assignTo(insiderAgent);
    expect(await callTool(insiderAgent, "chorus_update_task", { taskUuid: world.task, status: "in_progress" }))
      .toContain('1. "secret upstream" (status: in_progress, assignee: secret assignee [agent], session: secret session)');
  });

  it("hides links the same way for an agent without an owner", async () => {
    const ownerless = { ...outsiderAgent, ownerUuid: undefined };
    const text = await callTool(ownerless, "chorus_get_task", { taskUuid: world.task });
    for (const secret of secrets()) expect(text).not.toContain(secret);
  });

  it("judges a deleted stored blocker by its stored project, and hides one without", async () => {
    await forceAsInsider();
    await db.task.deleteMany({ where: { uuid: { in: [world.upstream, world.local] } } });
    expect((await storedMove(insider)).blockers).toEqual([blocker(), localBlocker()]);
    expect((await storedMove(outsider)).blockers).toEqual([HIDDEN, localBlocker()]);
    const old = JSON.stringify({ from: "assigned", to: "in_progress", blockers: [blocker, localBlocker].map((entry) => ({ uuid: entry().uuid })) });
    await db.activity.updateMany({ where: { targetUuid: world.task, action: "force_status_change" }, data: { value: old } });
    expect((await storedMove(insider)).blockers).toEqual([HIDDEN, HIDDEN]);
  });

  it.each([["chorus_claim_task", {}], ["chorus_pm_assign_task", { agentUuid: true }]])("%s warns about a hidden dependency", async (name, extra) => {
    const run = (auth: AgentAuthContext) => callTool(auth, name, { taskUuid: world.task, ...("agentUuid" in extra && { agentUuid: auth.actorUuid }) });
    expect(await run(outsiderAgent)).toContain("also depends on 1 task in projects you can't access");
    await db.task.update({ where: { uuid: world.task }, data: { status: "open", assigneeType: null, assigneeUuid: null } });
    expect(await run(insiderAgent)).not.toContain("can't access");
  });

  it("shows a stored blocker again once the viewer gets access", async () => {
    await forceAsInsider();
    const full = { from: "assigned", to: "in_progress", blockers: [blocker(), localBlocker()] };
    expect(await storedMove(insider)).toEqual(full);
    expect(await storedMove(outsider)).toEqual({ ...full, blockers: [HIDDEN, localBlocker()] });
    await db.project.updateMany({ where: { name: "secret project" }, data: { visibility: "public" } });
    expect(await storedMove({ ...outsider })).toEqual(full);
  });

  it("records every skipped blocker, and hides them from the person who forced the move", async () => {
    const response = await forceAs(outsider);
    for (const secret of secrets()) expect(JSON.stringify(response)).not.toContain(secret);
    expect((await storedMove(outsider)).blockers).toEqual([HIDDEN, localBlocker()]);
    expect((await storedMove(insider)).blockers).toEqual([blocker(), localBlocker()]);
  });

  it.each([
    ["the board", () => board.forceMoveTaskToColumnAction(world.task, "in_progress")],
    ["MCP", async () => {
      await assignTo(outsiderAgent, "to_verify");
      return callTool(outsiderAgent, "chorus_admin_reopen_task", { taskUuid: world.task, force: true });
    }],
  ])("a forced start from %s records every skipped blocker, and each reader sees only their own", async (_label, force) => {
    state.auth = outsider;
    const response = JSON.stringify(await force());
    for (const secret of [...secrets(), "hidden"]) expect(response).not.toContain(secret);
    expect((await storedMove(outsider)).blockers).toEqual([HIDDEN, localBlocker()]);
    expect((await storedMove(insider)).blockers).toEqual([blocker(), localBlocker()]);
  });

  it("hides every other project when there is no viewer", async () => {
    const other = (await db.project.create({ data: { companyUuid, name: "public", createdByUuid: insider.actorUuid } })).uuid;
    expect([...await visibleLinkProjects(null, [open], [open, other])]).toEqual([open]);
    expect([...await visibleLinkProjects(outsider, [open], [open, other])]).toEqual([open, other]);
  });

  it("leaves a new task without links as it was", async () => {
    expect(await createTask({ companyUuid, projectUuid: open, title: "new", createdByUuid: outsider.actorUuid }))
      .toMatchObject({ dependsOn: [], dependedBy: [] });
  });
});
