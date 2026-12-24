/**
 * Which folder assigned or re-pinned work gets, through every action, route and tool that assigns work to an agent.
 * Runs the real services on an in-memory database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

import { callRoute, mcpTools, startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import { registerPmTools } from "@/mcp/tools/pm";
import * as taskActions from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import * as ideaActions from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { POST as claimTaskRoute } from "@/app/api/tasks/[uuid]/claim/route";
import { POST as claimIdeaRoute } from "@/app/api/ideas/[uuid]/claim/route";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let projectUuid: string;
let owner: UserAuthContext;
let member: UserAuthContext;
let admin: UserAuthContext;
let runner: AgentAuthContext;
let sibling: AgentAuthContext;
let stranger: AgentAuthContext;
let chosen: string;
let other: string;
let siblings: string;

const FIXED = { host: "fixed-host", cwd: "/fixed/folder" };

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  companyUuid = (await db.company.create({ data: { name: "targets" } })).uuid;
  const user = async (name: string): Promise<UserAuthContext> => ({
    type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: name } })).uuid,
  });
  // The first user of a company is an automatic admin of some projects, so no caller is the first.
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
  const place = async (cwd: string, { actorUuid: agentUuid } = runner) =>
    (await db.agentInstance.create({ data: { companyUuid, agentUuid, host: "host", cwd } })).uuid;
  chosen = await place("/chosen");
  other = await place("/other");
  siblings = await place("/siblings", sibling);
}, 60_000);
afterAll(() => stop?.());

beforeEach(async () => {
  projectUuid = (await db.project.create({ data: { companyUuid, name: "project", createdByUuid: owner.actorUuid } })).uuid;
});

type Kind = "task" | "idea";
type Pin = { assigneeType: string | null; assigneeUuid: string | null; cwdSource: string | null; cwdHost: string | null; runtimeCwd: string | null };
const NO_FOLDER = { cwdSource: null, cwdHost: null, runtimeCwd: null };
const unassigned: Pin = { assigneeType: null, assigneeUuid: null, ...NO_FOLDER };
const plain = (agent = runner): Pin => ({ assigneeType: "agent", assigneeUuid: agent.actorUuid, ...NO_FOLDER });
const pinnedTo = (instance: string): Pin => ({ assigneeType: "agent_instance", assigneeUuid: instance, ...NO_FOLDER });
const inFolder = (instance: string): Pin =>
  ({ ...pinnedTo(instance), cwdSource: "project_fixed", cwdHost: "old-host", runtimeCwd: "/old/folder" });

async function create(kind: Kind, pin: Pin = unassigned, link: { ideaUuid?: string; parentUuid?: string } = {}): Promise<string> {
  const data = { companyUuid, projectUuid, title: "work", createdByUuid: owner.actorUuid, ...pin, ...link };
  return kind === "task"
    ? (await db.task.create({ data: { ...data, status: pin.assigneeUuid ? "assigned" : "open" } })).uuid
    : (await db.idea.create({ data: { ...data, status: pin.assigneeUuid ? "elaborating" : "open" } })).uuid;
}
async function stored(kind: Kind, uuid: string): Promise<Pin> {
  const query = { where: { uuid }, select: { assigneeType: true, assigneeUuid: true, cwdSource: true, cwdHost: true, runtimeCwd: true } };
  return kind === "task" ? db.task.findUniqueOrThrow(query) : db.idea.findUniqueOrThrow(query);
}
const assignedValue = async (uuid: string) =>
  (await db.activity.findFirst({ where: { targetUuid: uuid, action: "assigned" } }))?.value ?? null;

/** Saves the user's fixed folder for the runner in this project. */
async function fixFolder(user = owner) {
  await db.projectAgentCwdPreference.create({
    data: { companyUuid, userUuid: user.actorUuid, projectUuid, agentUuid: runner.actorUuid, ...FIXED },
  });
}
async function fixedPin(): Promise<Pin> {
  const { uuid } = await db.agentInstance.findFirstOrThrow({ where: { agentUuid: runner.actorUuid, ...FIXED } });
  return { ...pinnedTo(uuid), cwdSource: "project_fixed", cwdHost: FIXED.host, runtimeCwd: FIXED.cwd };
}

const rest = (route: unknown, uuid: string, body: object) => callRoute(route, { uuid }, body);
const tool = (name: string, args: Record<string, unknown>) =>
  mcpTools((server) => registerPmTools(server, state.auth as AgentAuthContext)).call(name, args);

type Way = { kind: Kind; byAgent?: true; logs?: true; reassigns?: true; run: (uuid: string, agent: string, instance?: string) => Promise<unknown> };
const assignments: Record<string, Way> = {
  "task action": { kind: "task", logs: true, reassigns: true, run: taskActions.claimTaskToAgentAction },
  "idea action": { kind: "idea", logs: true, reassigns: true, run: ideaActions.claimIdeaToAgentAction },
  "task route": { kind: "task", reassigns: true, run: (uuid, agentUuid, instanceUuid) => rest(claimTaskRoute, uuid, { agentUuid, instanceUuid }) },
  // The idea route refuses an idea that already has an assignee.
  "idea route": { kind: "idea", run: (uuid, agentUuid, instanceUuid) => rest(claimIdeaRoute, uuid, { agentUuid, instanceUuid }) },
  "task tool": {
    kind: "task", byAgent: true, logs: true, reassigns: true,
    run: (taskUuid, agentUuid, instanceUuid) => tool("chorus_pm_assign_task", { taskUuid, agentUuid, instanceUuid }),
  },
  "idea tool": {
    kind: "idea", byAgent: true, logs: true, reassigns: true,
    run: (ideaUuid, assigneeUuid, instanceUuid) =>
      tool("chorus_pm_assign_idea", { ideaUuid, assigneeType: "agent", assigneeUuid, instanceUuid }),
  },
};

describe.each(Object.entries(assignments))("assigning through the %s", (_name, { kind, byAgent, logs, reassigns, run }) => {
  const manager = (): AuthContext => (byAgent ? sibling : owner);
  const outsider = (): AuthContext => (byAgent ? stranger : member);

  it("uses the fixed folder, with or without an instance ID", async () => {
    await fixFolder();
    state.auth = manager();
    for (const instance of [chosen, undefined]) {
      const uuid = await create(kind);
      await run(uuid, runner.actorUuid, instance);
      const pin = await fixedPin();
      expect(await stored(kind, uuid)).toEqual(pin);
      if (logs) {
        expect(await assignedValue(uuid)).toMatchObject({
          instanceUuid: pin.assigneeUuid, resolvedCwdAgentUuid: runner.actorUuid, resolvedCwdSource: "project_fixed",
          resolvedCwdHost: FIXED.host, resolvedRuntimeCwd: FIXED.cwd,
        });
      }
    }
  });

  it("without a fixed folder, uses the instance ID or assigns the plain agent", async () => {
    state.auth = manager();
    for (const [instance, pin] of [[chosen, pinnedTo(chosen)], [undefined, plain()]] as const) {
      const uuid = await create(kind);
      await run(uuid, runner.actorUuid, instance);
      expect(await stored(kind, uuid)).toEqual(pin);
      if (logs) expect(JSON.stringify(await assignedValue(uuid))).not.toContain("resolvedCwd");
    }
  });

  it("ignores a fixed folder that someone else saved", async () => {
    await fixFolder(member);
    state.auth = manager();
    const uuid = await create(kind);
    await run(uuid, runner.actorUuid, chosen);
    expect(await stored(kind, uuid)).toEqual(pinnedTo(chosen));
  });

  describe.runIf(reassigns)("again", () => {
    it.each([["an instance", () => pinnedTo(other)], ["a fixed folder", () => inFolder(other)]])(
      "keeps a pin to %s that the caller may not see, and answers as if there were none", async (_label, pin) => {
        state.auth = outsider();
        const answers = [];
        for (const before of [pin(), plain()]) {
          const uuid = await create(kind, before);
          const answer = JSON.stringify(await run(uuid, runner.actorUuid)).replaceAll(uuid, "ID");
          answers.push(answer.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME"));
          expect(await stored(kind, uuid)).toEqual(before);
        }
        expect(answers[0]).toBe(answers[1]);
      },
    );

    it("clears the pin for a caller who may see it", async () => {
      for (const caller of byAgent ? [sibling, runner] : [owner, admin]) {
        state.auth = caller;
        const uuid = await create(kind, inFolder(other));
        await run(uuid, runner.actorUuid);
        expect(await stored(kind, uuid)).toEqual(plain());
      }
    });

    it("drops the pin when the agent changes", async () => {
      state.auth = outsider();
      // The caller's own agent, and one they may not manage either.
      for (const next of [stranger, sibling]) {
        const uuid = await create(kind, inFolder(other));
        await run(uuid, next.actorUuid);
        expect(await stored(kind, uuid)).toEqual(plain(next));
      }
    });

    it("refuses an instance the caller may not choose, and keeps the pin", async () => {
      state.auth = outsider();
      const uuid = await create(kind, pinnedTo(other));
      expect(JSON.stringify(await run(uuid, runner.actorUuid, chosen))).toMatch(/not found|Failed to claim/);
      expect(await stored(kind, uuid)).toEqual(pinnedTo(other));
      expect(await assignedValue(uuid)).toBeNull();
    });

    it("moves work pinned elsewhere to the fixed folder", async () => {
      await fixFolder();
      state.auth = manager();
      const uuid = await create(kind, pinnedTo(other));
      await run(uuid, runner.actorUuid);
      expect(await stored(kind, uuid)).toEqual(await fixedPin());
    });
  });
});

describe.each([
  ["task", taskActions.reassignTaskInstanceNoWakeAction],
  ["idea", ideaActions.reassignIdeaInstanceNoWakeAction],
] as const)("re-pinning a %s before a wake", (kind, repin) => {
  const run = async (before: Pin) => {
    state.auth = owner;
    const uuid = await create(kind, before);
    expect(await repin(uuid, runner.actorUuid, chosen)).toEqual({ success: true });
    expect(await assignedValue(uuid)).toBeNull();
    return stored(kind, uuid);
  };

  it("uses the fixed folder for work that has no folder yet", async () => {
    await fixFolder();
    for (const before of [plain(), plain(stranger)]) expect(await run(before)).toEqual(await fixedPin());
  });

  it("leaves work that already has a folder where it is while a fixed folder is saved", async () => {
    await fixFolder();
    for (const before of [pinnedTo(other), inFolder(other)]) expect(await run(before)).toEqual(before);
  });

  it("without a fixed folder, pins to the chosen instance", async () => {
    for (const before of [plain(), pinnedTo(other), inFolder(other)]) expect(await run(before)).toEqual(pinnedTo(chosen));
  });
});

describe("a task whose idea is already pinned to the agent, with a fixed folder saved later", () => {
  const { "task route": route, "task tool": mcpTool, "task action": action } = assignments;
  const ways: [string, Way, () => AuthContext][] = [["action", action, () => owner], ["route", route, () => owner], ["tool", mcpTool, () => sibling]];
  const ideas = (): [Pin, Pin?][] => [[pinnedTo(other)], [inFolder(other)], [pinnedTo(other), unassigned], [unassigned, pinnedTo(other)]];
  const taskOf = async (idea: Pin, before = unassigned, parent?: Pin) => {
    const parentUuid = parent && (await create("idea", parent));
    return create("task", before, { ideaUuid: await create("idea", idea, { parentUuid }) });
  };
  beforeEach(() => fixFolder());

  it.each(ways)(
    "keeps the idea's folder through the %s, unless the caller sends an instance", async (_name, way, caller) => {
      state.auth = caller();
      for (const [idea, parent] of ideas()) {
        for (const [instance, pin] of [[undefined, plain()], [chosen, pinnedTo(chosen)]] as const) {
          const uuid = await taskOf(idea, unassigned, parent);
          await way.run(uuid, runner.actorUuid, instance);
          expect(await stored("task", uuid)).toEqual(pin);
          if (way.logs) expect(JSON.stringify(await assignedValue(uuid))).not.toContain("resolvedCwd");
        }
      }
    },
  );

  it.each(ways)(
    "uses the fixed folder through the %s when the idea is not pinned to that agent", async (_name, way, caller) => {
      state.auth = caller();
      for (const idea of [plain(), pinnedTo(siblings)]) {
        const uuid = await taskOf(idea);
        await way.run(uuid, runner.actorUuid);
        expect(await stored("task", uuid)).toEqual(await fixedPin());
      }
    },
  );

  it("is re-pinned to the chosen instance", async () => {
    state.auth = owner;
    for (const before of [plain(), pinnedTo(other)]) {
      const uuid = await taskOf(pinnedTo(other), before);
      expect(await taskActions.reassignTaskInstanceNoWakeAction(uuid, runner.actorUuid, chosen)).toEqual({ success: true });
      expect(await stored("task", uuid)).toEqual(pinnedTo(chosen));
    }
  });

  describe("in the assign dialog", () => {
    const shown = (taskUuid: string) => taskActions.getAgentInstancesAction(runner.actorUuid, projectUuid, taskUuid);
    const showsFixedFolder = async (taskUuid: string) => {
      const answer = await shown(taskUuid);
      expect(answer).toMatchObject({ canPin: true, resolvedTarget: { source: "project_fixed", ...FIXED } });
      expect(answer).not.toHaveProperty("followedIdea");
    };
    beforeEach(() => { state.auth = owner; });

    it("shows the folder of the pinned idea and links to it", async () => {
      for (const [idea, parent] of ideas()) {
        const uuid = await taskOf(idea, unassigned, parent);
        const pinned = await db.idea.findFirstOrThrow({ where: { projectUuid, assigneeUuid: other }, orderBy: { id: "desc" } });
        expect(await shown(uuid)).toMatchObject({
          canPin: true,
          resolvedTarget: idea.runtimeCwd ? { host: "old-host", cwd: "/old/folder" } : { host: "host", cwd: "/other" },
          followedIdea: { isRoot: !parent || !!parent.assigneeUuid, link: { uuid: pinned.uuid, title: "work", projectUuid } },
        });
      }
    });

    it("shows the root idea's folder when the task's own idea is pinned to another one", async () => {
      const uuid = await taskOf(pinnedTo(chosen), unassigned, pinnedTo(other));
      const root = await db.idea.findFirstOrThrow({ where: { projectUuid, assigneeUuid: other } });
      expect(await shown(uuid)).toMatchObject({
        resolvedTarget: { host: "host", cwd: "/other" }, followedIdea: { isRoot: true, link: { uuid: root.uuid } },
      });
    });

    it("shows the fixed folder without an idea that is pinned to that agent", async () => {
      await showsFixedFolder(await create("task"));
      for (const idea of [unassigned, plain(), pinnedTo(siblings)]) await showsFixedFolder(await taskOf(idea));
    });

    it("leaves the choice to the user when no fixed folder is saved", async () => {
      await db.projectAgentCwdPreference.deleteMany({ where: { projectUuid } });
      const answer = await shown(await taskOf(pinnedTo(other)));
      expect(answer).toMatchObject({ canPin: true, resolvedTarget: { source: "unconfigured", cwd: null } });
      expect(answer).not.toHaveProperty("followedIdea");
    });

    it("shows nothing to a user who may not manage the agent", async () => {
      await fixFolder(member);
      state.auth = member;
      expect(await shown(await taskOf(pinnedTo(other)))).toEqual({ canPin: false, instances: [], resolvedTarget: null });
    });

    it("says nothing about an idea in a project the user can't open, or a task there", async () => {
      const hidden = await db.project.create({
        data: { companyUuid, name: "hidden project", visibility: "private", createdByUuid: member.actorUuid },
      });
      const secret = await db.idea.create({
        data: { companyUuid, projectUuid: hidden.uuid, title: "secret idea", createdByUuid: member.actorUuid, ...pinnedTo(other), status: "elaborating" },
      });
      const answer = await shown(await create("task", unassigned, { ideaUuid: secret.uuid }));
      expect(answer).toMatchObject({ canPin: true, resolvedTarget: { cwd: "/other" }, followedIdea: { isRoot: true, link: null } });
      for (const detail of [secret.uuid, secret.title, hidden.uuid]) expect(JSON.stringify(answer)).not.toContain(detail);

      const task = await db.task.create({
        data: { companyUuid, projectUuid: hidden.uuid, title: "secret task", createdByUuid: member.actorUuid, ideaUuid: secret.uuid },
      });
      expect(await shown(task.uuid)).toEqual({ canPin: false, instances: [], resolvedTarget: null });
    });
  });
});

it.each([["task", claimTaskRoute], ["idea", claimIdeaRoute]] as const)("an agent that claims a %s itself gets no pin", async (kind, route) => {
  await fixFolder();
  state.auth = runner;
  const uuid = await create(kind);
  expect(await rest(route, uuid, {})).toMatchObject({ status: 200 });
  expect(await stored(kind, uuid)).toEqual(plain());
});
