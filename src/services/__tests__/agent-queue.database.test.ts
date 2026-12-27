import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "../../generated/prisma/client";
import { UnresolvedDependenciesError } from "@/services/unresolved-dependencies-error";
import type { AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

import { getAgentQueue, type AgentQueue } from "../agent-queue.service";
import { updateTask } from "../task.service";

const NOW = new Date("2026-03-01T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

let database: PGlite;
let server: PGLiteSocketServer;
let directory: string;
let pool: pg.Pool;
let queries = 0;

function createClient() {
  const client = new PrismaClient({ adapter: new PrismaPg(pool), log: [{ emit: "event", level: "query" }] });
  client.$on("query", () => { queries += 1; });
  return client;
}
let db: ReturnType<typeof createClient>;

beforeAll(async () => {
  database = new PGlite();
  for (const name of (await readdir("prisma/migrations")).filter((entry) => /^\d/.test(entry)).sort()) {
    await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-agent-queue-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = createClient();
  state.db = db;
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await pool?.end();
  await server?.stop();
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

let companyUuid: string;
let owner: AuthContext;
let stranger: AuthContext;
let agentUuid: string;
let otherAgentUuid: string;
let instanceUuid: string;
let publicProject: string;
let privateProject: string;

const newProject = async (name: string, visibility: string) =>
  (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: owner.actorUuid } })).uuid;

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "Queue" } })).uuid;
  const newUser = async (name: string): Promise<AuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, name, oidcSub: randomUUID() } });
    return { type: "user", companyUuid, actorUuid: uuid };
  };
  owner = await newUser("Owner");
  stranger = await newUser("Stranger");
  const newAgent = async (name: string) =>
    (await db.agent.create({ data: { companyUuid, name, ownerUuid: owner.actorUuid } })).uuid;
  agentUuid = await newAgent("Worker");
  otherAgentUuid = await newAgent("Zed");
  instanceUuid = (await db.agentInstance.create({ data: { companyUuid, agentUuid, host: "box", cwd: "/work" } })).uuid;
  publicProject = await newProject("Public", "public");
  privateProject = await newProject("Private", "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "admin" } });
});

async function newTask(title: string, data: Partial<Prisma.TaskUncheckedCreateInput> = {}): Promise<string> {
  const { uuid } = await db.task.create({ data: {
    companyUuid, projectUuid: publicProject, title, status: "assigned", createdByUuid: owner.actorUuid,
    assigneeType: "agent", assigneeUuid: agentUuid, assignedAt: ago(60), ...data,
  } });
  return uuid;
}

const newIdea = async (title: string, projectUuid = publicProject) =>
  (await db.idea.create({ data: { companyUuid, projectUuid, title, createdByUuid: owner.actorUuid } })).uuid;

const newProposal = async (inputType: string, inputUuids: string[]) =>
  (await db.proposal.create({ data: {
    companyUuid, projectUuid: publicProject, title: "Plan", inputType, inputUuids, status: "approved", createdByUuid: owner.actorUuid,
  } })).uuid;

async function checkIn(taskUuid: string, data: { agent?: string; lastActiveAt?: Date; status?: string; checkoutAt?: Date } = {}) {
  const session = await db.agentSession.create({ data: {
    companyUuid, agentUuid: data.agent ?? agentUuid, name: "s", status: data.status ?? "active", lastActiveAt: data.lastActiveAt ?? ago(1),
  } });
  await db.sessionTaskCheckin.create({ data: { sessionUuid: session.uuid, taskUuid, checkoutAt: data.checkoutAt } });
}

async function newConnection(data: { agent?: string; status?: string; lastSeenAt?: Date } = {}) {
  const connection = await db.daemonConnection.create({ data: {
    companyUuid, agentUuid: data.agent ?? agentUuid, clientType: "other", host: randomUUID(),
    status: data.status ?? "online", lastSeenAt: data.lastSeenAt ?? NOW,
  } });
  return connection.uuid;
}

async function run(
  entityType: string,
  entityUuid: string,
  data: { agent?: string; status?: string; sessionId?: string; connectionUuid?: string } = {},
) {
  const agent = data.agent ?? agentUuid;
  await db.daemonExecution.create({ data: {
    companyUuid, agentUuid: agent, connectionUuid: data.connectionUuid ?? await newConnection({ agent }),
    entityType, entityUuid, status: data.status ?? "running", sessionId: data.sessionId ?? "",
  } });
}

const read = async (viewer = owner, options: Parameters<typeof getAgentQueue>[2] = {}) => {
  const queue = await getAgentQueue(viewer, agentUuid, { now: NOW, ...options });
  if (!queue) throw new Error("no queue");
  return queue;
};
const groups = ({ now, inProgress, nextUp }: AgentQueue) => ({
  now: now.map((e) => e.title), inProgress: inProgress.map((e) => e.title), nextUp: nextUp.map((e) => e.title),
});

describe("getAgentQueue against an isolated database", () => {
  it("returns null for an unknown agent and an agent of another company", async () => {
    expect(await getAgentQueue(owner, randomUUID())).toBeNull();
    expect(await getAgentQueue({ ...owner, companyUuid: randomUUID() }, agentUuid)).toBeNull();
  });

  it("covers all three groups across two projects, in the shared order", async () => {
    const own = { projectUuid: privateProject };
    await checkIn(await newTask("now low", { status: "in_progress", priority: "low" }));
    await run("task", await newTask("now high", { ...own, status: "in_progress", priority: "high" }));
    await newTask("active low", { status: "in_progress", priority: "low", assignedAt: ago(90) });
    await newTask("active medium", { ...own, status: "in_progress" });
    await newTask("next late", { assignedAt: ago(10) });
    await newTask("next early", { ...own, assignedAt: ago(20) });
    await newTask("next high", { status: "open", priority: "high", assignedAt: null });
    await run("task", await newTask("next queued", { priority: "low" }), { status: "queued" });

    const queue = await read();
    expect(groups(queue)).toEqual({
      now: ["now high", "now low"],
      inProgress: ["active medium", "active low"],
      nextUp: ["next queued", "next high", "next early", "next late"],
    });
    expect(queue.nextUp.map((e) => e.queued)).toEqual([true, false, false, false]);
    expect(queue).toMatchObject({
      generatedAt: NOW.toISOString(),
      agent: { uuid: agentUuid, name: "Worker" },
      totals: { now: 2, inProgress: 2, nextUp: 4 },
      leftOut: 0,
    });
    expect(queue.nextUp[2]).toEqual({
      taskUuid: expect.any(String), title: "next early", status: "assigned", priority: "medium",
      projectUuid: privateProject, projectName: "Private", ideaUuid: null, ideaTitle: null,
      assignedAt: ago(20).toISOString(), pinnedTo: null, queued: false, blockers: [], ready: true,
    });
  });

  it("includes both assignee kinds and leaves out other owners and finished work", async () => {
    await newTask("agent");
    await newTask("pinned", { assigneeType: "agent_instance", assigneeUuid: instanceUuid, assignedAt: ago(50) });
    await newTask("owner's", { assigneeType: "user", assigneeUuid: owner.actorUuid });
    await newTask("other agent's", { assigneeUuid: otherAgentUuid });
    for (const status of ["to_verify", "done", "closed"]) await newTask(status, { status });
    expect(groups(await read())).toEqual({ now: [], inProgress: [], nextUp: ["agent", "pinned"] });
  });

  it("shows any task the agent works on under Now, once, whatever its status or owner", async () => {
    const both = await newTask("both", { status: "in_progress" });
    await checkIn(both);
    await run("task", both);
    await checkIn(await newTask("review", { status: "to_verify", assignedAt: ago(50) }));
    await run("task", await newTask("foreign", { assigneeUuid: otherAgentUuid, assignedAt: ago(40) }), { sessionId: "review:task:x" });
    const queue = await read();
    expect(groups(queue)).toEqual({ now: ["both", "review", "foreign"], inProgress: [], nextUp: [] });
    expect(queue.now.map((e) => [e.sources, e.assignedToAgent])).toEqual([
      [["checkin", "run"], true], [["checkin"], true], [["run"], false],
    ]);
  });

  it("ignores stale, closed and finished check-ins, and runs on dead connections", async () => {
    const status = "in_progress";
    await checkIn(await newTask("stale", { status }), { lastActiveAt: ago(61) });
    await checkIn(await newTask("closed", { status }), { status: "closed" });
    await checkIn(await newTask("checked out", { status }), { checkoutAt: ago(1) });
    await run("task", await newTask("offline", { status }), { connectionUuid: await newConnection({ status: "offline" }) });
    await run("task", await newTask("silent", { status }), { connectionUuid: await newConnection({ lastSeenAt: ago(30) }) });
    await run("task", await newTask("ended", { status }), { status: "ended" });
    await run("task", await newTask("interrupted", { status }), { status: "interrupted" });
    await run("task", await newTask("dead queue"), { status: "queued", connectionUuid: await newConnection({ status: "offline" }) });
    const queue = await read();
    expect(queue.totals).toEqual({ now: 0, inProgress: 7, nextUp: 1 });
    expect(queue.nextUp[0].queued).toBe(false);
  });

  it("counts an idea run for in-progress tasks of every input idea, and for no other task", async () => {
    const [first, second, direct] = [await newIdea("First"), await newIdea("Second"), await newIdea("Direct")];
    const proposalUuid = await newProposal("idea", [first, second]);
    await newTask("planned", { status: "in_progress", proposalUuid });
    await newTask("waiting", { proposalUuid });
    await newTask("quick", { status: "in_progress", ideaUuid: direct, assignedAt: ago(50) });
    await newTask("unrelated", { status: "in_progress" });
    await newTask("from a document", { status: "in_progress", proposalUuid: await newProposal("document", [second]), assignedAt: ago(40) });
    await run("idea", second);
    await run("idea", direct);

    const queue = await read();
    expect(groups(queue)).toEqual({
      now: ["planned", "quick"], inProgress: ["unrelated", "from a document"], nextUp: ["waiting"],
    });
    expect(queue.now.map((e) => e.sources)).toEqual([["idea_run"], ["idea_run"]]);
    // The entry names the first input idea, as everywhere else.
    expect(queue.now[0]).toMatchObject({ ideaUuid: first, ideaTitle: "First" });
  });

  it("ignores proposal, document, conversation, review and queued runs of an idea", async () => {
    const ideaUuid = await newIdea("Idea");
    const proposalUuid = await newProposal("idea", [ideaUuid]);
    await newTask("task", { status: "in_progress", proposalUuid });
    await run("proposal", proposalUuid);
    await run("document", randomUUID());
    await run("daemon_session", randomUUID());
    await run("idea", ideaUuid, { sessionId: `review:idea:${ideaUuid}` });
    await run("idea", ideaUuid, { status: "queued" });
    expect(groups(await read())).toEqual({ now: [], inProgress: ["task"], nextUp: [] });
  });

  it("names the other agents that work on an in-progress task, once each and by name", async () => {
    const shared = await newTask("shared", { status: "in_progress" });
    const alone = await newTask("alone", { status: "in_progress", assignedAt: ago(50) });
    const amy = (await db.agent.create({ data: { companyUuid, name: "Amy" } })).uuid;
    await run("task", shared, { agent: otherAgentUuid });
    await checkIn(shared, { agent: otherAgentUuid });
    await checkIn(shared, { agent: amy });
    await checkIn(alone, { agent: amy, lastActiveAt: ago(61) });
    await run("task", alone, { agent: amy, connectionUuid: await newConnection({ agent: amy, status: "offline" }) });
    await run("task", alone, { agent: otherAgentUuid, status: "queued" });

    const queue = await read();
    expect(groups(queue)).toEqual({ now: [], inProgress: ["shared", "alone"], nextUp: [] });
    expect(queue.inProgress.map((e) => e.workedOnBy)).toEqual([
      [{ uuid: amy, name: "Amy" }, { uuid: otherAgentUuid, name: "Zed" }], [],
    ]);
  });

  it("keeps a blocked task in place, and is ready exactly when the task may start", async () => {
    const blockedBy = async (title: string, status: string, assignedMinutesAgo: number) => {
      const taskUuid = await newTask(title, { assignedAt: ago(assignedMinutesAgo) });
      const dependsOnUuid = await newTask(`dependency of ${title}`, { status, assigneeType: null, assigneeUuid: null });
      await db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
    };
    const statuses = ["open", "assigned", "in_progress", "to_verify", "done", "closed"];
    for (const [i, status] of statuses.entries()) await blockedBy(status, status, 50 - i);
    await newTask("free", { assignedAt: ago(1) });

    const queue = await read();
    expect(queue.nextUp.map((e) => e.title)).toEqual([...statuses, "free"]);
    expect(queue.nextUp.map((e) => e.ready)).toEqual([false, false, false, false, true, true, true]);
    for (const { taskUuid, ready } of queue.nextUp) {
      const refused = await updateTask(taskUuid, { status: "in_progress" }).then(() => false, (error: unknown) => {
        expect(error).toBeInstanceOf(UnresolvedDependenciesError);
        return true;
      });
      expect(ready).toBe(!refused);
    }
  });

  it("hides titles, projects and ideas the reader cannot see, and keeps the places", async () => {
    const hiddenIdea = await newIdea("Secret idea", privateProject);
    const openIdea = await newIdea("Open idea");
    await newTask("Secret", { projectUuid: privateProject, priority: "high", ideaUuid: openIdea });
    await newTask("Visible, hidden idea", { ideaUuid: hiddenIdea });
    await newTask("Visible", { ideaUuid: openIdea, priority: "low" });

    const hidden = await read(stranger);
    expect(hidden.nextUp.map((e) => [e.title, e.projectName, e.ideaUuid, e.ideaTitle])).toEqual([
      [null, null, null, null],
      ["Visible, hidden idea", "Public", null, null],
      ["Visible", "Public", openIdea, "Open idea"],
    ]);
    const shown = await read(owner);
    expect(shown.nextUp.map((e) => e.taskUuid)).toEqual(hidden.nextUp.map((e) => e.taskUuid));
    expect(shown.nextUp.map((e) => [e.title, e.ideaTitle])).toEqual([
      ["Secret", "Open idea"], ["Visible, hidden idea", "Secret idea"], ["Visible", "Open idea"],
    ]);
  });

  it("shows the pinned machine and folder only to readers of the agent's connections", async () => {
    await newTask("pinned", { assigneeType: "agent_instance", assigneeUuid: instanceUuid });
    const self: AuthContext = { type: "agent", companyUuid, actorUuid: agentUuid, ownerUuid: owner.actorUuid };
    expect((await read(owner)).nextUp[0].pinnedTo).toEqual({ host: "box", cwd: "/work" });
    expect((await read(self)).nextUp[0].pinnedTo).toEqual({ host: "box", cwd: "/work" });
    expect((await read(stranger)).nextUp[0]).toMatchObject({ title: "pinned", pinnedTo: null });
  });

  it("leaves out and counts tasks outside the given projects, in every group", async () => {
    const outside = { projectUuid: privateProject };
    await newTask("inside");
    await newTask("outside next", outside);
    await newTask("outside active", { ...outside, status: "in_progress" });
    await run("task", await newTask("outside now", { ...outside, assigneeUuid: otherAgentUuid }));
    const queue = await read(owner, { projectUuids: [publicProject] });
    expect(groups(queue)).toEqual({ now: [], inProgress: [], nextUp: ["inside"] });
    expect(queue).toMatchObject({ totals: { now: 0, inProgress: 0, nextUp: 1 }, leftOut: 3 });
    expect(await read(owner, { projectUuids: [] })).toMatchObject({ nextUp: [], leftOut: 4 });
  });

  /** Adds tasks to every group, across both projects, each with a dependency, a pin and an idea. */
  async function fillGroups(perGroup: number, proposalUuid: string, connectionUuid: string) {
    const rows = (["now", "in_progress", "assigned"] as const).flatMap((kind) =>
      Array.from({ length: perGroup }, (_, i) => ({
        kind,
        data: {
          uuid: randomUUID(), companyUuid, projectUuid: i % 2 ? publicProject : privateProject, title: `${kind} ${i}`,
          status: kind === "now" ? "in_progress" : kind, createdByUuid: owner.actorUuid, assignedAt: ago(i), proposalUuid,
          ...(i % 2 ? { assigneeType: "agent", assigneeUuid: agentUuid } : { assigneeType: "agent_instance", assigneeUuid: instanceUuid }),
        },
      })));
    await db.task.createMany({ data: rows.map((row) => row.data) });
    const taskRun = { companyUuid, connectionUuid, entityType: "task", status: "running" };
    await db.daemonExecution.createMany({
      data: rows.filter((row) => row.kind === "now").map((row) => ({ ...taskRun, agentUuid, entityUuid: row.data.uuid })),
    });
    await db.daemonExecution.createMany({
      data: rows.filter((row) => row.kind === "in_progress")
        .map((row) => ({ ...taskRun, agentUuid: otherAgentUuid, entityUuid: row.data.uuid })),
    });
    const next = rows.filter((row) => row.kind === "assigned").map((row) => row.data.uuid);
    await db.taskDependency.createMany({ data: next.map((taskUuid) => ({ taskUuid, dependsOnUuid: rows[0].data.uuid })) });
  }

  it("runs the same number of queries for 5 and for 50 tasks in each group", async () => {
    const ideaUuid = await newIdea("Idea");
    const proposalUuid = await newProposal("idea", [ideaUuid]);
    const connectionUuid = await newConnection();
    const foreign = await newTask("foreign", { assigneeUuid: otherAgentUuid });
    await run("task", foreign);
    await run("idea", await newIdea("Elsewhere"));
    const count = async () => {
      queries = 0;
      const { totals } = await read();
      return { totals, queries };
    };
    await fillGroups(5, proposalUuid, connectionUuid);
    // The first read also looks up the company's first user, which the access check then caches.
    await read();
    const few = await count();
    await fillGroups(45, proposalUuid, connectionUuid);
    const many = await count();
    expect(few.totals).toEqual({ now: 6, inProgress: 5, nextUp: 5 });
    expect(many.totals).toEqual({ now: 51, inProgress: 50, nextUp: 50 });
    expect(few.queries).toBeGreaterThan(5);
    expect(many.queries).toBe(few.queries);
  });

  it("returns the first 100 entries of each group and the full counts", async () => {
    await fillGroups(101, await newProposal("idea", [await newIdea("Idea")]), await newConnection());
    const queue = await read();
    expect([queue.now.length, queue.inProgress.length, queue.nextUp.length]).toEqual([100, 100, 100]);
    expect(queue.totals).toEqual({ now: 101, inProgress: 101, nextUp: 101 });
    // ago(100) was assigned first; the cut removes the end of the order.
    expect(queue.nextUp[0].title).toBe("assigned 100");
    expect(queue.nextUp.map((e) => e.title)).not.toContain("assigned 0");
  });
});
