// The Pixel View lists a project as active only if that project's own scene would show an agent. The list and the
// scene are separate queries, so this runs both against PostgreSQL on the same rows. Needs RESEARCH_DATABASE_URL
// (a database with the current schema pushed), like the other *.database tests.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const connectionString = process.env.RESEARCH_DATABASE_URL;
const createDatabase = () => new PrismaClient({
  adapter: new PrismaPg({ connectionString }), log: [{ emit: "event", level: "query" }],
});

const OTHER_STATUSES = ["open", "assigned", "to_verify", "done", "closed"];
// What the viewer should be offered. Every other visible project has work that does not count.
const ACTIVE = ["assignee", "checkin", "instance", "private-member", "private-mixed"];
const VISIBLE = [
  ...ACTIVE, "idea-only", "offline", "person", "private-outsider", "stale-checkin",
  ...OTHER_STATUSES.map((status) => `status-${status}`),
].sort();

describe.skipIf(!connectionString)("active projects and their scenes, on PostgreSQL", () => {
  let db: ReturnType<typeof createDatabase>;
  let activity: typeof import("@/services/agent-activity.service");
  let companyUuid: string;
  let auth: AuthContext;
  let users: Record<"founder" | "viewer" | "member" | "outsider", string>;
  let agents: Record<"member" | "outsider" | "offline" | "instanceOwner", string>;
  const projects = new Map<string, string>();
  const queries: string[] = [];

  const project = async (name: string, data: { visibility?: string; groupUuid?: string; members?: string[] } = {}) => {
    const { uuid } = await db.project.create({
      data: { companyUuid, name, visibility: data.visibility ?? "public", groupUuid: data.groupUuid },
    });
    for (const userUuid of data.members ?? []) {
      await db.projectMember.create({ data: { companyUuid, projectUuid: uuid, userUuid, role: "editor" } });
    }
    projects.set(name, uuid);
    return uuid;
  };
  const task = async (projectUuid: string, assigneeType: string, assigneeUuid: string, status = "in_progress") =>
    (await db.task.create({
      data: { companyUuid, projectUuid, title: `${status} task`, status, assigneeType, assigneeUuid, createdByUuid: users.founder },
    })).uuid;
  const session = async (agentUuid: string, lastActiveAt = new Date()) =>
    (await db.agentSession.create({ data: { companyUuid, agentUuid, name: "worker", lastActiveAt } })).uuid;

  const options = () => activity.listWorkspaceScopeOptions(auth);
  const listed = async () => {
    const { groups, ungrouped } = await options();
    return [...groups.flatMap((group) => group.projects), ...ungrouped];
  };
  const scene = (name: string) =>
    activity.getWorkspaceAgents(companyUuid, { kind: "project", projectUuid: projects.get(name)! }, { auth });

  beforeAll(async () => {
    db = createDatabase();
    state.db = db;
    db.$on("query", (event) => queries.push(event.query));
    activity = await import("@/services/agent-activity.service");
    companyUuid = (await db.company.create({ data: { name: "active projects" } })).uuid;
    const user = async (name: string) => (await db.user.create({ data: { companyUuid, oidcSub: name, name } })).uuid;
    // The founder comes first, so the automatic-admin fallback lands on a user who owns no agent and is not the viewer.
    users = { founder: await user("founder"), viewer: await user("viewer"), member: await user("member"), outsider: await user("outsider") };
    auth = { type: "user", companyUuid, actorUuid: users.viewer };
    const agent = async (name: string, ownerUuid: string) =>
      (await db.agent.create({ data: { companyUuid, name, ownerUuid } })).uuid;
    agents = {
      member: await agent("Member agent", users.member),
      outsider: await agent("Outsider agent", users.outsider),
      offline: await agent("Offline agent", users.member),
      instanceOwner: await agent("Instance agent", users.member),
    };
    // Online means a fresh session here; the offline agent's last one went stale two hours ago.
    const memberSession = await session(agents.member);
    const outsiderSession = await session(agents.outsider);
    await session(agents.instanceOwner);
    const staleSession = await session(agents.offline, new Date(Date.now() - 2 * 60 * 60 * 1000));
    const instance = await db.agentInstance.create({ data: { companyUuid, agentUuid: agents.instanceOwner, host: "box" } });

    const busy = await db.projectGroup.create({ data: { companyUuid, name: "Busy group" } });
    const quiet = await db.projectGroup.create({ data: { companyUuid, name: "Quiet group" } });

    await task(await project("assignee", { groupUuid: busy.uuid }), "agent", agents.member);
    await task(await project("instance"), "agent_instance", instance.uuid);
    const checkedIn = await task(await project("checkin"), "user", users.member);
    await db.sessionTaskCheckin.create({ data: { sessionUuid: outsiderSession, taskUuid: checkedIn } });

    await task(await project("person", { groupUuid: quiet.uuid }), "user", users.member);
    await task(await project("offline"), "agent", agents.offline);
    const left = await task(await project("stale-checkin"), "user", users.member);
    await db.sessionTaskCheckin.create({ data: { sessionUuid: staleSession, taskUuid: left } });
    await db.sessionTaskCheckin.create({ data: { sessionUuid: memberSession, taskUuid: left, checkoutAt: new Date() } });
    for (const status of OTHER_STATUSES) await task(await project(`status-${status}`), "agent", agents.member, status);
    await db.idea.create({
      data: {
        companyUuid, projectUuid: await project("idea-only"), title: "Being planned", status: "elaborating",
        assigneeType: "agent", assigneeUuid: agents.member, createdByUuid: users.founder,
      },
    });

    const membersOnly = { visibility: "private", members: [users.viewer, users.member] };
    await task(await project("private-member", membersOnly), "agent", agents.member);
    await task(await project("private-outsider", membersOnly), "agent", agents.outsider);
    const mixed = await project("private-mixed", membersOnly);
    await task(mixed, "agent", agents.outsider);
    await task(mixed, "agent", agents.member);
    await task(await project("private-hidden", { visibility: "private", members: [users.member] }), "agent", agents.member);
  });

  afterAll(async () => {
    if (!db) return;
    const where = { companyUuid };
    await db.sessionTaskCheckin.deleteMany({ where: { session: where } });
    for (const model of [db.agentSession, db.task, db.idea, db.projectMember, db.project, db.projectGroup, db.agentInstance, db.agent, db.user] as const) {
      await (model as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: companyUuid } });
    await db.$disconnect();
  });

  it("marks exactly the projects where an online agent has a task in progress", async () => {
    const all = await listed();
    expect(all.map((p) => p.name).sort()).toEqual(VISIBLE);
    expect(all.filter((p) => p.active).map((p) => p.name).sort()).toEqual(ACTIVE);
  });

  it("never sends a project the viewer cannot access", async () => {
    const hidden = projects.get("private-hidden")!;
    expect(JSON.stringify(await options())).not.toContain(hidden);
    await expect(scene("private-hidden")).rejects.toThrow();
  });

  it("offers only the groups that hold an active project, through the marks on their projects", async () => {
    const { groups } = await options();
    expect(groups.map((group) => [group.name, group.projects.some((p) => p.active)]))
      .toEqual([["Busy group", true], ["Quiet group", false]]);
  });

  it("shows at least one agent in the scene of every active project", async () => {
    for (const { name, active } of await listed()) {
      if (active) expect((await scene(name)).length, `scene of ${name}`).toBeGreaterThan(0);
    }
  });

  it("follows the scene's member rule in private projects", async () => {
    expect((await scene("private-member")).map((a) => a.name)).toEqual(["Member agent"]);
    // Only a non-member's agent works here: the scene is empty, so the project is not offered.
    expect(await scene("private-outsider")).toEqual([]);
    expect((await scene("private-mixed")).map((a) => a.name)).toEqual(["Member agent"]);
  });

  it("uses the same number of queries however many projects are visible, private ones included", async () => {
    const count = async () => {
      queries.length = 0;
      await options();
      return queries.length;
    };
    const before = await count();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) {
      await task(await project(`more-public-${i}`), "agent", agents.member);
      await task(await project(`more-private-${i}`, { visibility: "private", members: [users.viewer, users.member] }), "agent", agents.member);
    }
    expect(await count()).toBe(before);
    expect((await listed()).filter((p) => p.active)).toHaveLength(ACTIVE.length + 40);
  });
});
