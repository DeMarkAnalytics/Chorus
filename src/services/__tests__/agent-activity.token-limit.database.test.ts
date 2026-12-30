// Pixel View and token limits on a real database: the limit comes from stored readings through a raw query, so this
// runs the whole path, from the rows to the list the browser gets. Runs on PGlite always, and on PostgreSQL when
// RESEARCH_DATABASE_URL is set.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import type { AuthContext } from "@/types/auth";
import { PrismaClient } from "../../generated/prisma/client";
import { startDatabase } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const startPostgres = async () => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  return { db, stop: () => db.$disconnect() };
};
const backends: [string, () => Promise<{ db: PrismaClient; stop: () => Promise<void> }>][] = [
  ["PGlite", startDatabase],
  ...(databaseUrl ? [["PostgreSQL", startPostgres] as [string, typeof startPostgres]] : []),
];

const H = 60 * 60 * 1000;
const D = 24 * H;

describe.each(backends)("Pixel View and token limits on %s", (_name, start) => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let activity: typeof import("@/services/agent-activity.service");
  let limits: typeof import("@/services/plan-limit.service");
  let companyUuid: string;
  let auth: AuthContext;
  let owner: string;
  let main: string;
  let other: string;
  const agents: Record<string, string> = {};
  const tasks: Record<string, string> = {};
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const ahead = (ms: number) => new Date(now.getTime() + ms);

  const KIND = { claude_code: "daemon", codex: "codex" } as const;
  const agent = async (name: string, clients: (keyof typeof KIND)[], taskStatus = "in_progress") => {
    const { uuid } = await db.agent.create({ data: { companyUuid, name, ownerUuid: owner } });
    agents[name] = uuid;
    for (const clientType of clients) {
      await db.daemonConnection.create({ data: { companyUuid, agentUuid: uuid, clientType, host: "box", cwd: "/work", lastSeenAt: now } });
    }
    tasks[name] = (await db.task.create({
      data: { companyUuid, projectUuid: main, title: `Task of ${name}`, status: taskStatus, assigneeType: "agent", assigneeUuid: uuid, createdByUuid: owner },
    })).uuid;
    return uuid;
  };
  const reading = (
    name: string, window: "five_hour" | "seven_day", usedPercent: number, resetsAt: Date | null,
    rest: { client?: keyof typeof KIND; status?: string; observedAt?: Date } = {},
  ) => {
    const client = rest.client ?? "claude_code";
    return db.agentPlanLimitSample.create({
      data: {
        companyUuid, agentUuid: agents[name], credentialKey: `${name}:${KIND[client]}`, credentialKind: KIND[client], source: client,
        window, usedPercent, resetsAt, status: rest.status ?? "allowed", observedAt: rest.observedAt ?? ago(30 * H),
      },
    });
  };
  const run = async (name: string, taskUuid: string, startedAt: Date) => {
    const session = await db.daemonSession.create({ data: { companyUuid, agentUuid: agents[name], sessionId: `task:${taskUuid}` } });
    return db.daemonSessionTurn.create({ data: { sessionUuid: session.uuid, seq: 1, trigger: "task_assigned", status: "running", startedAt } });
  };
  const view = async (scope: Parameters<typeof activity.getWorkspaceAgents>[1] = { kind: "all" }, as = auth) =>
    new Map((await activity.getWorkspaceAgents(companyUuid, scope, { auth: as, now })).map((entry) => [entry.name, entry]));
  const work = (name: string) => ({ type: "task", uuid: tasks[name], title: `Task of ${name}`, projectUuid: main });
  const arcade = (name: string, state: "out" | "near", resetsAt: Date) => ({
    key: agents[name], name, activity: "idle", source: "lifecycle", limit: { state, resetsAt: resetsAt.toISOString() }, relatedEntity: work(name),
  });
  const atWork = (name: string) => ({ key: agents[name], name, activity: "working", source: "lifecycle", entity: work(name) });

  beforeAll(async () => {
    ({ db, stop } = await start());
    state.db = db;
    [activity, limits] = await Promise.all([import("@/services/agent-activity.service"), import("@/services/plan-limit.service")]);
    companyUuid = (await db.company.create({ data: { name: "token limits in Pixel View" } })).uuid;
    const user = async (name: string) => (await db.user.create({ data: { companyUuid, oidcSub: `${name}-${companyUuid}`, name } })).uuid;
    owner = await user("owner");
    auth = { type: "user", companyUuid, actorUuid: await user("viewer") };
    main = (await db.project.create({ data: { companyUuid, name: "Shop" } })).uuid;
    other = (await db.project.create({ data: { companyUuid, name: "Billing" } })).uuid;

    // Used up for the week. Its last reading is 30 hours old, as it cannot run to make a new one.
    await agent("Ember", ["claude_code"]);
    await reading("Ember", "seven_day", 100, ahead(2 * D), { status: "rejected" });
    await reading("Ember", "seven_day", 40, ahead(2 * D), { observedAt: ago(3 * D) });
    // At the built-in stop threshold of 90, with no run.
    await agent("Onyx", ["claude_code"]);
    await reading("Onyx", "seven_day", 92, ahead(3 * D));
    // The same reading under its own threshold of 95.
    await agent("Quill", ["claude_code"]);
    await reading("Quill", "seven_day", 92, ahead(3 * D));
    await db.agentSessionLimit.create({
      data: { companyUuid, agentUuid: agents.Quill, fiveHourSlowPercent: 70, fiveHourStopPercent: 90, weeklySlowPercent: 70, weeklyStopPercent: 95, updatedByUuid: owner },
    });
    // Two clients, one of them used up.
    await agent("Sable", ["claude_code", "codex"]);
    await reading("Sable", "seven_day", 100, ahead(2 * D));
    await reading("Sable", "seven_day", 20, ahead(4 * D), { client: "codex" });
    // Two clients: one used up for two hours and at its weekly threshold, the other at its weekly threshold.
    await agent("Atlas", ["claude_code", "codex"]);
    await reading("Atlas", "five_hour", 100, ahead(2 * H), { observedAt: ago(H) });
    await reading("Atlas", "seven_day", 93, ahead(3 * D), { observedAt: ago(H) });
    await reading("Atlas", "seven_day", 96, ahead(4 * D), { client: "codex" });
    // Used up, and its task waits for review.
    await agent("Nova", ["claude_code"], "to_verify");
    await reading("Nova", "seven_day", 100, ahead(2 * D));
    // Used up by the readings, but online only through a terminal session.
    await agent("Hazel", []);
    await db.agentSession.create({ data: { companyUuid, agentUuid: agents.Hazel, name: "terminal", lastActiveAt: now } });
    await reading("Hazel", "seven_day", 100, ahead(2 * D));
    // The limit has reset since the reading.
    await agent("Fig", ["claude_code"]);
    await reading("Fig", "five_hour", 100, ago(H), { status: "rejected" });
    // Used up, with nothing to work on.
    agents.Wren = (await db.agent.create({ data: { companyUuid, name: "Wren", ownerUuid: owner } })).uuid;
    await db.daemonConnection.create({ data: { companyUuid, agentUuid: agents.Wren, clientType: "codex", host: "box", cwd: "/work", lastSeenAt: now } });
    await reading("Wren", "seven_day", 100, ahead(5 * D), { client: "codex" });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    const where = { companyUuid };
    await db.daemonSessionTurn.deleteMany({ where: { session: where } });
    for (const model of [
      db.daemonSession, db.daemonConnection, db.agentPlanLimitSample, db.agentSessionLimit, db.agentSession, db.task, db.project, db.agent, db.user,
    ] as const) {
      await (model as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: companyUuid } });
    await stop();
  });

  it("puts an agent in the arcade whose last reading is older than 24 hours, while its reset is ahead", async () => {
    // The dashboard's state no longer sees that reading.
    expect((await limits.agentLimitStates(companyUuid, [agents.Ember], now)).get(agents.Ember)).toBe("ok");
    expect((await view()).get("Ember")).toEqual(arcade("Ember", "out", ahead(2 * D)));
  });

  it("puts an agent at its stop threshold in the arcade, and reads an agent's own threshold", async () => {
    const shown = await view();
    expect(shown.get("Onyx")).toEqual(arcade("Onyx", "near", ahead(3 * D)));
    expect(shown.get("Quill")).toEqual(atWork("Quill"));
  });

  it("moves an agent with two clients only when both are limited, and names the time from both", async () => {
    const shown = await view();
    expect(shown.get("Sable")).toEqual(atWork("Sable"));
    // Near, until the earlier of the two weekly resets: the 5-hour reset would leave it at its threshold.
    expect(shown.get("Atlas")).toEqual(arcade("Atlas", "near", ahead(3 * D)));
  });

  it("leaves the others as they are: waiting on a person, without a daemon, after the reset", async () => {
    const shown = await view();
    expect(shown.get("Nova")).toMatchObject({ activity: "waiting", wait: { on: "human", kind: "review" }, entity: work("Nova") });
    expect(shown.get("Nova")).not.toHaveProperty("limit");
    expect(shown.get("Hazel")).toEqual(atWork("Hazel"));
    expect(shown.get("Fig")).toEqual(atWork("Fig"));
  });

  it("shows the state and the time of an agent without work", async () => {
    expect((await view()).get("Wren")).toEqual({
      key: agents.Wren, name: "Wren", activity: "idle", source: "lifecycle", limit: { state: "out", resetsAt: ahead(5 * D).toISOString() },
    });
  });

  it("keeps an agent in the arcade in the view of its project, and out of a project it has no work in", async () => {
    const inMain = await view({ kind: "project", projectUuid: main });
    expect(inMain.get("Ember")).toEqual(arcade("Ember", "out", ahead(2 * D)));
    expect(inMain.get("Onyx")).toEqual(arcade("Onyx", "near", ahead(3 * D)));
    expect(inMain.has("Wren")).toBe(false);
    expect((await view({ kind: "project", projectUuid: other })).size).toBe(0);
  });

  it("gives the owner and every other viewer the same, and nothing of the reading but the state and the time", async () => {
    const shared = await view();
    const owned = await view({ kind: "all" }, { type: "user", companyUuid, actorUuid: owner });
    expect([...owned]).toEqual([...shared]);
    const sent = JSON.stringify([...shared.values()]);
    expect(sent).not.toMatch(/usedPercent|credential|observedAt|rejected|daemon|codex|claude/);
    expect(Object.keys(shared.get("Ember")!.limit!)).toEqual(["state", "resetsAt"]);
  });

  it("keeps an agent in its place for a live run in another project: near its limit always, used up when the run is newer", async () => {
    const elsewhere = (await db.task.create({
      data: { companyUuid, projectUuid: other, title: "Elsewhere", status: "open", createdByUuid: owner },
    })).uuid;
    await run("Onyx", elsewhere, ago(40 * H));
    const emberRun = await run("Ember", elsewhere, ago(40 * H));
    let inMain = await view({ kind: "project", projectUuid: main });
    expect(inMain.get("Onyx")).toEqual(atWork("Onyx"));
    // This run began before the reading that says "used up": it is the run that was refused.
    expect(inMain.get("Ember")).toEqual(arcade("Ember", "out", ahead(2 * D)));

    await db.daemonSessionTurn.update({ where: { uuid: emberRun.uuid }, data: { startedAt: ago(5 * 60_000) } });
    inMain = await view({ kind: "project", projectUuid: main });
    expect(inMain.get("Ember")).toEqual(atWork("Ember"));

    // When the runs end, both go to the arcade.
    await db.daemonSessionTurn.updateMany({ where: { session: { companyUuid } }, data: { status: "ended", endedAt: now } });
    inMain = await view({ kind: "project", projectUuid: main });
    expect(inMain.get("Onyx")).toEqual(arcade("Onyx", "near", ahead(3 * D)));
    expect(inMain.get("Ember")).toEqual(arcade("Ember", "out", ahead(2 * D)));
  });
});
