import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

import { getDependencyBlockers, type BlockerState } from "../dependency-blockers.service";
import { startDatabase } from "../design-plugins/__tests__/design-database-kit";
import { accessibleProjectUuids } from "../project-access.service";

const HIDDEN = { kind: "dependency", task: { hidden: true } };

let queries = 0;
let db: PrismaClient;
let stop: () => Promise<void>;

beforeAll(async () => {
  ({ db, stop } = await startDatabase(() => { queries += 1; }));
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

let companyUuid: string;
/** Sees both projects. */
let member: AuthContext;
/** Sees the public project only, and no connection of the agent. */
let outsider: AuthContext;
let agentUuid: string;
let instanceUuid: string;
let publicProject: string;
let privateProject: string;

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "Blockers" } })).uuid;
  const newUser = async (name: string): Promise<AuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, name, oidcSub: randomUUID(), avatarSeed: `seed of ${name}` } });
    return { type: "user", companyUuid, actorUuid: uuid };
  };
  member = await newUser("Member");
  outsider = await newUser("Outsider");
  agentUuid = (await db.agent.create({ data: { companyUuid, name: "Worker", ownerUuid: member.actorUuid } })).uuid;
  instanceUuid = (await db.agentInstance.create({ data: { companyUuid, agentUuid, host: "box", cwd: "/work" } })).uuid;
  const newProject = async (name: string, visibility: string) =>
    (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: member.actorUuid } })).uuid;
  publicProject = await newProject("Public", "public");
  privateProject = await newProject("Private", "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: member.actorUuid, role: "admin" } });
});

/** A task that hasn't started and has no owner, in the public project, unless `data` says otherwise. */
async function newTask(title: string, data: Partial<Prisma.TaskUncheckedCreateInput> = {}): Promise<string> {
  const { uuid } = await db.task.create({ data: {
    companyUuid, projectUuid: publicProject, title, status: "open", createdByUuid: member.actorUuid, ...data,
  } });
  return uuid;
}
const secret = (title: string, data: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
  newTask(title, { ...data, projectUuid: privateProject });

/** Makes `taskUuid` depend on each of the others, in this order. */
async function depend(taskUuid: string, ...dependsOn: string[]) {
  for (const dependsOnUuid of dependsOn) await db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
}

/** A chain: each task depends on the next one. Returns the first. */
async function chain(...taskUuids: string[]) {
  for (const [index, taskUuid] of taskUuids.slice(0, -1).entries()) await depend(taskUuid, taskUuids[index + 1]);
  return taskUuids[0];
}

async function read(viewer: AuthContext, ...taskUuids: string[]) {
  const tasks = await db.task.findMany({ where: { uuid: { in: taskUuids } }, select: { uuid: true, projectUuid: true } });
  return getDependencyBlockers(viewer, tasks, new Set(await accessibleProjectUuids(viewer)));
}
/** The blockers of one task, or null when it has none. */
const blockersOf = async (viewer: AuthContext, taskUuid: string) => (await read(viewer, taskUuid)).get(taskUuid) ?? null;

const blocking = (uuid: string, title: string, state: BlockerState, assignee: object | null = null, projectUuid = publicProject) =>
  ({
    uuid, projectUuid, title, state, assignee,
    ...(state === "waits_for_review" && { reviewers: [{ type: "user", uuid: member.actorUuid, name: "Member" }] }),
  });
const blocker = (task: object, clearFirst: object[] = []) => ({ kind: "dependency", task, clearFirst });

describe("getDependencyBlockers against an isolated database", () => {
  it("returns every direct unfinished dependency with its state, and leaves out finished ones", async () => {
    const task = await newTask("task");
    const working = await newTask("working", { status: "in_progress" });
    const review = await newTask("review", { status: "to_verify" });
    const ready = await newTask("ready", { status: "assigned" });
    const waiting = await newTask("waiting");
    const below = await newTask("below");
    await depend(waiting, below, await newTask("finished below", { status: "done" }));
    await depend(task, working, await newTask("done", { status: "done" }), review, await newTask("closed", { status: "closed" }), ready, waiting);

    expect(await blockersOf(member, task)).toEqual([
      blocker(blocking(working, "working", "in_progress")),
      blocker(blocking(review, "review", "waits_for_review")),
      blocker(blocking(ready, "ready", "ready")),
      blocker(blocking(waiting, "waiting", "waiting"), [blocking(below, "below", "ready")]),
    ]);
  });

  it("leaves out a task that waits for nothing, or only for finished tasks", async () => {
    const free = await newTask("free");
    const cleared = await newTask("cleared");
    await depend(cleared, await newTask("done", { status: "done" }), await newTask("closed", { status: "closed" }));
    expect(await read(member, free, cleared)).toEqual(new Map());
    expect(await read(member)).toEqual(new Map());
  });

  it("names the owner of each task, or none", async () => {
    const user = { assigneeType: "user", assigneeUuid: member.actorUuid };
    const task = await newTask("task");
    const waiting = await newTask("of a person", user);
    const below = await newTask("of an agent", { status: "in_progress", assigneeType: "agent", assigneeUuid: agentUuid });
    const nobody = await newTask("of nobody", { status: "to_verify" });
    const gone = await newTask("of a deleted agent", { assigneeType: "agent", assigneeUuid: randomUUID() });
    await depend(waiting, below);
    await depend(task, waiting, nobody, gone, await secret("in another project", user));

    const person = { type: "user", uuid: member.actorUuid, name: "Member", avatarSeed: "seed of Member" };
    expect(await blockersOf(member, task)).toEqual([
      blocker(blocking(waiting, "of a person", "waiting", person), [
        blocking(below, "of an agent", "in_progress", { type: "agent", uuid: agentUuid, name: "Worker" }),
      ]),
      blocker(blocking(nobody, "of nobody", "waits_for_review")),
      blocker(blocking(gone, "of a deleted agent", "ready")),
      blocker(blocking(expect.any(String), "in another project", "ready", person, privateProject)),
    ]);
  });

  it("shows a pinned owner as a plain agent to a viewer who can't see the machine", async () => {
    const pinned = { assigneeType: "agent_instance", assigneeUuid: instanceUuid };
    const task = await newTask("task");
    const direct = await newTask("direct", pinned);
    const below = await newTask("below", { ...pinned, status: "in_progress" });
    await depend(task, await chain(direct, below));

    const self: AuthContext = { type: "agent", companyUuid, actorUuid: agentUuid, ownerUuid: member.actorUuid };
    for (const viewer of [member, self]) {
      const instance = { type: "agent_instance", uuid: instanceUuid, name: "Worker" };
      expect(await blockersOf(viewer, task)).toEqual([
        blocker(blocking(direct, "direct", "waiting", instance), [blocking(below, "below", "in_progress", instance)]),
      ]);
    }
    const agent = { type: "agent", uuid: agentUuid, name: "Worker" };
    const shown = await blockersOf(outsider, task);
    expect(shown).toEqual([
      blocker(blocking(direct, "direct", "waiting", agent), [blocking(below, "below", "in_progress", agent)]),
    ]);
    expect(JSON.stringify(shown)).not.toContain(instanceUuid);
  });

  it("follows a chain to the first task that can move, and names a task at the end of two paths once", async () => {
    const task = await newTask("task");
    const [first, second, review, behind] = [
      await newTask("first"), await newTask("second"), await newTask("review", { status: "to_verify" }), await newTask("behind"),
    ];
    const [split, left, right, shared] = [await newTask("split"), await newTask("left"), await newTask("right"), await newTask("shared")];
    await depend(task, await chain(first, second, review, behind), split);
    await depend(split, left, right);
    await depend(left, shared);
    await depend(right, shared, review);

    const end = blocking(review, "review", "waits_for_review");
    expect(await blockersOf(member, task)).toEqual([
      blocker(blocking(first, "first", "waiting"), [end]),
      blocker(blocking(split, "split", "waiting"), [blocking(shared, "shared", "ready"), end]),
    ]);
  });

  it("returns a hidden blocker as one entry that says only hidden, also for two of them", async () => {
    const task = await newTask("task");
    const before = await newTask("before", { status: "in_progress" });
    const after = await newTask("after", { status: "in_progress" });
    const one = await secret("Secret one", { status: "in_progress", assigneeType: "agent", assigneeUuid: agentUuid });
    const two = await secret("Secret two");
    await depend(task, before, one, after, two);
    const single = await newTask("single");
    await depend(single, two);

    const shown = await read(outsider, task, single);
    expect(shown.get(task)).toEqual([
      blocker(blocking(before, "before", "in_progress")), HIDDEN, blocker(blocking(after, "after", "in_progress")),
    ]);
    expect(shown.get(single)).toEqual([HIDDEN]);
    expect(JSON.stringify([...shown])).not.toMatch(new RegExp(`Secret|${one}|${two}|${privateProject}|${agentUuid}`));

    const worker = { type: "agent", uuid: agentUuid, name: "Worker" };
    expect((await read(member, task)).get(task)).toEqual([
      blocker(blocking(before, "before", "in_progress")),
      blocker(blocking(one, "Secret one", "in_progress", worker, privateProject)),
      blocker(blocking(after, "after", "in_progress")),
      blocker(blocking(two, "Secret two", "ready", null, privateProject)),
    ]);
  });

  it("stops a chain at a hidden task, and names hidden ends once", async () => {
    const task = await newTask("task");
    const direct = await newTask("direct");
    const visibleEnd = await newTask("visible end", { status: "in_progress" });
    const behind = await newTask("Behind the hidden task", { status: "in_progress" });
    const [one, two] = [await secret("Secret one"), await secret("Secret two")];
    await depend(one, behind);
    await depend(task, direct);
    await depend(direct, one, visibleEnd, two);

    const shown = await blockersOf(outsider, task);
    expect(shown).toEqual([
      blocker(blocking(direct, "direct", "waiting"), [{ hidden: true }, blocking(visibleEnd, "visible end", "in_progress")]),
    ]);
    expect(JSON.stringify(shown)).not.toMatch(new RegExp(`Secret|Behind|${one}|${two}|${behind}`));

    // A task whose only unfinished dependency is hidden is waiting, not ready.
    const alone = await newTask("alone");
    const waits = await newTask("waits for a hidden task");
    await depend(alone, await chain(waits, two));
    expect(await blockersOf(outsider, alone)).toEqual([
      blocker(blocking(waits, "waits for a hidden task", "waiting"), [{ hidden: true }]),
    ]);
  });

  it("gives a blocked task in a hidden project exactly one hidden blocker, whatever blocks it", async () => {
    const visible = await newTask("Visible blocker", { status: "in_progress", assigneeType: "agent", assigneeUuid: agentUuid });
    const one = await secret("one");
    const several = await secret("several");
    const free = await secret("free");
    await depend(one, visible);
    await depend(several, visible, await secret("Secret"), await chain(await newTask("Waiting"), await newTask("Below")));
    await depend(free, await newTask("done", { status: "done" }));

    const shown = await read(outsider, one, several, free);
    expect([...shown]).toEqual(expect.arrayContaining([[one, [HIDDEN]], [several, [HIDDEN]]]));
    expect(shown.size).toBe(2);
    expect(JSON.stringify([...shown.values()])).toBe(JSON.stringify([[HIDDEN], [HIDDEN]]));
    // The same tasks for a viewer of the project.
    expect((await read(member, one, several, free)).get(several)).toHaveLength(3);
  });

  // Chorus refuses a dependency on a task of another company. These rows stand for damaged data.
  describe("with a task of another company", () => {
    let elsewhere: string;
    let foreignProject: string;
    const foreign = (data: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
      newTask("Foreign task", { companyUuid: elsewhere, projectUuid: foreignProject, ...data });
    /** Passes the foreign project as visible, which a real viewer never has. The private project stays hidden. */
    const readWithForeignProject = (viewer: AuthContext, ...taskUuids: string[]) => getDependencyBlockers(
      viewer, taskUuids.map((uuid) => ({ uuid, projectUuid: publicProject })), new Set([publicProject, foreignProject]),
    );

    beforeEach(async () => {
      elsewhere = (await db.company.create({ data: { name: "Elsewhere" } })).uuid;
      foreignProject = (await db.project.create({
        data: { companyUuid: elsewhere, name: "Foreign", visibility: "public", createdByUuid: randomUUID() },
      })).uuid;
    });

    it("counts it as one hidden blocker when a task depends on it directly", async () => {
      const task = await newTask("task");
      const working = await newTask("working", { status: "in_progress" });
      const theirs = await foreign({ status: "in_progress", assigneeType: "agent", assigneeUuid: agentUuid });
      await depend(theirs, await foreign({ title: "Foreign below" }));
      await depend(task, theirs, working, await foreign(), await secret("Secret"));

      const expected = [HIDDEN, blocker(blocking(working, "working", "in_progress"))];
      for (const shown of [await read(outsider, task), await readWithForeignProject(member, task)]) {
        expect(shown).toEqual(new Map([[task, expected]]));
        expect(JSON.stringify([...shown])).not.toMatch(new RegExp(`Foreign|${theirs}|${foreignProject}|${elsewhere}`));
      }
      // Only that task: the task still can't start.
      const only = await newTask("only");
      await depend(only, theirs);
      expect(await blockersOf(member, only)).toEqual([HIDDEN]);
    });

    it("stops a chain at it, as at any hidden task", async () => {
      const task = await newTask("task");
      const waiting = await newTask("waiting");
      const working = await newTask("working", { status: "in_progress" });
      const theirs = await foreign();
      await depend(theirs, await newTask("Behind the foreign task", { status: "in_progress" }));
      await depend(task, waiting);
      await depend(waiting, theirs, working, await secret("Secret"));

      const expected = [blocker(blocking(waiting, "waiting", "waiting"), [{ hidden: true }, blocking(working, "working", "in_progress")])];
      for (const shown of [await read(outsider, task), await readWithForeignProject(member, task)]) {
        expect(shown).toEqual(new Map([[task, expected]]));
        expect(JSON.stringify([...shown])).not.toMatch(new RegExp(`Foreign|Behind|${theirs}|${foreignProject}`));
      }
    });

    it("returns nothing to a viewer of the other company, and nothing for its tasks", async () => {
      const stranger: AuthContext = { type: "user", companyUuid: elsewhere, actorUuid: randomUUID() };
      const working = await newTask("working", { status: "in_progress" });
      const task = await newTask("task");
      const theirs = await foreign();
      await depend(task, working);
      await depend(theirs, working);
      expect(await readWithForeignProject(stranger, task)).toEqual(new Map());
      expect(await readWithForeignProject(member, theirs)).toEqual(new Map());
      // A hidden task in the list is read by the same rule.
      const hiddenTask = { uuid: theirs, projectUuid: foreignProject };
      expect(await getDependencyBlockers(member, [hiddenTask], new Set([publicProject]))).toEqual(new Map());
    });
  });

  it("ends in a loop without a way out with a waiting blocker and nothing to clear", async () => {
    const task = await newTask("task");
    const [first, second] = [await newTask("first"), await newTask("second")];
    await depend(task, await chain(first, second, first));
    const back = await newTask("back");
    await depend(back, await chain(await newTask("through"), back));

    const shown = await read(member, task, back);
    expect(shown.get(task)).toEqual([blocker(blocking(first, "first", "waiting"))]);
    expect(shown.get(back)).toEqual([blocker(blocking(expect.any(String), "through", "waiting"))]);
  });

  it("reads a task once when it is in the list and also blocks another task of the list", async () => {
    const [first, second, below] = [await newTask("first"), await newTask("second"), await newTask("below", { status: "to_verify" })];
    await chain(first, second, below);
    const end = blocking(below, "below", "waits_for_review");
    expect(await read(member, first, second)).toEqual(new Map([
      [first, [blocker(blocking(second, "second", "waiting"), [end])]],
      [second, [blocker(end)]],
    ]));
  });

  it("reads nothing below a task that can already move, or below a hidden task", async () => {
    const countQueries = async (taskUuid: string) => {
      await read(outsider, taskUuid);
      queries = 0;
      const blockers = await read(outsider, taskUuid);
      return { states: blockers.get(taskUuid)!.map((entry) => ("clearFirst" in entry ? entry.task.state : "hidden")), queries };
    };
    const ends = async () => [
      await newTask("working", { status: "in_progress" }), await newTask("review", { status: "to_verify" }), await secret("Secret"),
    ];
    const short = await newTask("short");
    await depend(short, ...await ends());
    const long = await newTask("long");
    const tails = await ends();
    await depend(long, ...tails);
    for (const tail of tails) await depend(tail, await chain(await newTask("below"), await newTask("further below")));

    const [few, many] = [await countQueries(short), await countQueries(long)];
    expect(many.states).toEqual(["in_progress", "waits_for_review", "hidden"]);
    expect(many).toEqual(few);
  });

  it("uses the same number of queries for 2 and for 50 tasks with chains of the same length", async () => {
    /** `count` tasks, half of them in the private project, each at the top of its own chain of three. */
    async function tasksWithChains(count: number) {
      const tops: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const owner = i % 2
          ? { assigneeType: "agent_instance", assigneeUuid: instanceUuid }
          : { assigneeType: "user", assigneeUuid: member.actorUuid };
        tops.push(await chain(
          await (i % 2 ? newTask : secret)(`top ${i}`),
          await newTask(`first ${i}`, owner),
          await newTask(`second ${i}`, { assigneeType: "agent", assigneeUuid: agentUuid }),
          await newTask(`third ${i}`, { ...owner, status: "in_progress" }),
        ));
      }
      return tops;
    }
    const count = async (viewer: AuthContext, taskUuids: string[]) => {
      // The first read of a viewer also looks up the company's first user, which the access check then caches.
      await read(viewer, ...taskUuids);
      queries = 0;
      const blockers = await read(viewer, ...taskUuids);
      // Two of the queries belong to the test: the tasks and the visible projects.
      return { blocked: blockers.size, queries };
    };
    const few = await tasksWithChains(2);
    const many = await tasksWithChains(50);
    for (const viewer of [member, outsider]) {
      const [small, large] = [await count(viewer, few), await count(viewer, many)];
      expect([small.blocked, large.blocked]).toEqual([2, 50]);
      expect(small.queries).toBeGreaterThan(4);
      expect(large.queries).toBe(small.queries);
    }
  });
});
