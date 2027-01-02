// Who sees which agents and Schedules and who may change what, by direct calls on a real database.
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, caller: null as unknown }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.caller }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.caller,
}));

import AgentPage from "@/app/(dashboard)/agents/[uuid]/page";
import { sessionLimits } from "@/app/(dashboard)/agents/[uuid]/actions";
import { GET as capabilities } from "@/app/api/agents/[uuid]/capabilities/route";
import { GET as queue } from "@/app/api/agents/[uuid]/queue/route";
import { GET as dashboard } from "@/app/api/agents/dashboard/route";
import { GET as listJobs, POST as createJob } from "@/app/api/at-jobs/route";
import { GET as getJob } from "@/app/api/at-jobs/[uuid]/route";
import { GET as activity } from "@/app/api/session-limits/activity/route";
import { GET as listSchedules, POST as createSchedule } from "@/app/api/schedules/route";
import { DELETE as deleteSchedule, GET as getSchedule, PATCH as updateSchedule } from "@/app/api/schedules/[uuid]/route";
import { POST as pauseSchedule } from "@/app/api/schedules/[uuid]/pause/route";
import { POST as runSchedule } from "@/app/api/schedules/[uuid]/run/route";
import { GET as history } from "@/app/api/schedules/[uuid]/runs/route";
import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { clearAgentLimit, setAgentLimit, setCompanyDefault } from "@/services/session-limit.service";

const LIMIT = { unit: "percent", fiveHourSlowPercent: 41, fiveHourStopPercent: 42, weeklySlowPercent: 43, weeklyStopPercent: 44 } as const;

let db: PrismaClient;
let stop: () => Promise<void>;
let companyUuid: string;
let projectUuid: string;
let ownedAgent: string;
let ownerlessAgent: string;
let foreignAgent: string;
/** One agent of each person, by the person's name in `callers`. */
let ownAgents: Record<string, string>;
let scheduleUuid: string;
let jobUuid: string;
let callers: Record<string, UserAuthContext | AgentAuthContext>;

const template = { title: "Sweep", acceptanceCriteriaItems: [{ description: "Swept" }] };

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "Example" } })).uuid;
  const user = async (name: string, over: Partial<UserAuthContext> = {}): Promise<UserAuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, name, oidcSub: `${name}-${companyUuid}` } });
    return { type: "user", companyUuid, actorUuid: uuid, localAuthEnabled: true, ...over };
  };
  const owner = await user("Owner");
  const listed = await user("Listed");
  const people: Record<string, UserAuthContext> = {
    owner,
    other: await user("Other"),
    "workspace admin": await user("Admin", { workspaceAdmin: true }),
    "allow-listed": listed,
    "allow-listed without local accounts": { ...listed, localAuthEnabled: false },
  };
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", listed.actorUuid);
  const agent = (name: string, ownerUuid: string | null) =>
    db.agent.create({ data: { companyUuid, name, ownerUuid, roles: [], permissions: ["task:write"] } });
  ownedAgent = (await agent("Owned", owner.actorUuid)).uuid;
  ownerlessAgent = (await agent("Ownerless", null)).uuid;
  const own = async (name: string) => (await agent(`Agent of ${name}`, people[name].actorUuid)).uuid;
  const listedAgent = await own("allow-listed");
  ownAgents = {
    owner: ownedAgent, other: await own("other"), "workspace admin": await own("workspace admin"),
    "allow-listed": listedAgent, "allow-listed without local accounts": listedAgent,
  };
  const foreign = await db.company.create({ data: { name: "Foreign" } });
  foreignAgent = (await db.agent.create({ data: { companyUuid: foreign.uuid, name: "Foreign agent", ownerUuid: owner.actorUuid } })).uuid;
  // The key of an agent whose owner is allow-listed.
  const key: AgentAuthContext = {
    type: "agent", companyUuid, actorUuid: (await agent("Key", listed.actorUuid)).uuid, ownerUuid: listed.actorUuid,
    agentName: "Key", roles: ["admin_agent"], permissions: ["task:write"],
  };
  callers = { ...people, "agent key": key };
  projectUuid = (await db.project.create({ data: { companyUuid, name: "Public" } })).uuid;
  const job = { companyUuid, projectUuid, timezone: "UTC", assigneeUuid: ownedAgent, template, createdByType: "user", createdByUuid: owner.actorUuid };
  scheduleUuid = (await db.schedule.create({ data: { ...job, name: "Sweep", cron: "0 6 * * *" } })).uuid;
  jobUuid = (await db.atJob.create({ data: { ...job, name: "Once", runAt: new Date("2099-01-01T00:00:00Z") } })).uuid;
});
afterEach(() => vi.unstubAllEnvs());

type Handler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;
async function call(handler: unknown, uuid = "", method = "GET", body?: unknown) {
  const request = new NextRequest("http://localhost/api", {
    method, headers: { Origin: "http://localhost" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (handler as Handler)(request, { params: Promise.resolve({ uuid } as never) });
}
const status = async (...args: Parameters<typeof call>) => (await call(...args)).status;
const answer = async (handler: unknown, uuid: string) => {
  const response = await call(handler, uuid);
  return { status: response.status, body: await response.text() };
};
const openPage = (uuid: string) => AgentPage({ params: Promise.resolve({ uuid }) });
const PAGE_NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";
/** "saved", or the refusal's HTTP status. */
const outcome = (write: Promise<unknown>) => write.then(() => "saved", (error: { status?: number }) => error.status ?? String(error));
const overrides = () => db.agentSessionLimit.count({ where: { companyUuid, agentUuid: { not: null } } });
const defaults = () => db.agentSessionLimit.count({ where: { companyUuid, agentUuid: null } });

// [caller, sees the agents of other people and those without an owner]
const PEOPLE = [
  ["owner", false],
  ["other", false],
  ["workspace admin", true],
  ["allow-listed", true],
  ["allow-listed without local accounts", true],
] as const;

describe("viewing agents", () => {
  /** Agents by what they are to the caller. */
  const agentsFor = (name: string) => ({
    own: ownAgents[name],
    another: name === "owner" ? ownAgents.other : ownedAgent,
    ownerless: ownerlessAgent,
    foreign: foreignAgent,
  });

  beforeEach(async () => {
    // Something to leak: a skill and a task in the queue.
    for (const agentUuid of new Set([...Object.values(ownAgents), ownerlessAgent, foreignAgent])) {
      await db.agentCapabilitySnapshot.create({ data: {
        agentUuid, claudeCodeVersion: "unknown", reportedAt: new Date(), items: [{ type: "skill", name: "known-skill", source: "plugin" }],
      } });
      await db.task.create({ data: {
        companyUuid, projectUuid, title: "Queued task", status: "assigned", assigneeType: "agent", assigneeUuid: agentUuid,
        assignedAt: new Date(), createdByUuid: callers.owner.actorUuid,
      } });
    }
  });

  it.each(PEOPLE)("lists for %s: their own agents, and all others: %s", async (name, seesAll) => {
    state.caller = callers[name];
    const { status: code, body } = await answer(dashboard, "");
    expect(code).toBe(200);
    const everyone = [...new Set([...Object.values(ownAgents), ownerlessAgent, callers["agent key"].actorUuid])];
    const listed = (JSON.parse(body).data.agents as { uuid: string }[]).map((agent) => agent.uuid);
    expect(listed.sort()).toEqual((seesAll ? everyone : [ownAgents[name]]).sort());
    if (!seesAll) expect(body).not.toContain(name === "owner" ? "Agent of other" : "Owned");
    expect(body).not.toContain("Foreign");
  });

  it.each(PEOPLE)("opens for %s: their own agent, and all others: %s", async (name, seesAll) => {
    state.caller = callers[name];
    const unknown = randomUUID();
    const notFound = { capabilities: await answer(capabilities, unknown), queue: await answer(queue, unknown) };
    expect([notFound.capabilities.status, notFound.queue.status]).toEqual([404, 404]);

    const agents = agentsFor(name);
    for (const [kind, seen] of [["own", true], ["another", seesAll], ["ownerless", seesAll], ["foreign", false]] as const) {
      const uuid = agents[kind];
      if (seen) {
        const { name: agentName } = await db.agent.findUniqueOrThrow({ where: { uuid } });
        expect((await answer(capabilities, uuid)).body, kind).toContain("known-skill");
        const { body } = await answer(queue, uuid);
        for (const text of [agentName, "Queued task"]) expect(body, kind).toContain(text);
        expect(await sessionLimits(uuid), kind).toMatchObject({ name: agentName });
        const { props } = await openPage(uuid);
        expect(props, kind).toMatchObject({ name: agentName, summary: { online: false } });
      } else {
        // The very same answer as for an agent that does not exist.
        expect(await answer(capabilities, uuid), kind).toEqual(notFound.capabilities);
        expect(await answer(queue, uuid), kind).toEqual(notFound.queue);
        expect(await sessionLimits(uuid), kind).toBeNull();
        await expect(openPage(uuid), kind).rejects.toThrow(PAGE_NOT_FOUND);
      }
    }
  });

  it("refuses an agent key everywhere, also for itself and for its owner's agent", async () => {
    const key = callers["agent key"];
    state.caller = key;
    expect(await status(dashboard)).toBe(403);
    expect(await status(activity)).toBe(403);
    for (const uuid of [key.actorUuid, ownAgents["allow-listed"], ownedAgent, ownerlessAgent, foreignAgent]) {
      expect(await status(capabilities, uuid)).toBe(403);
      expect(await status(queue, uuid)).toBe(403);
      expect(await sessionLimits(uuid)).toBeNull();
      await expect(openPage(uuid)).rejects.toThrow(PAGE_NOT_FOUND);
    }
  });
});

describe("viewing schedules", () => {
  const reads = () => [[listSchedules], [getSchedule, scheduleUuid], [history, scheduleUuid], [listJobs], [getJob, jobUuid]] as const;

  it.each(PEOPLE)("shows them to: %s", async (name) => {
    state.caller = callers[name];
    for (const [handler, uuid] of reads()) expect(await status(handler, uuid)).toBe(200);
  });

  it("refuses an agent key", async () => {
    state.caller = callers["agent key"];
    for (const [handler, uuid] of reads()) expect(await status(handler, uuid)).toBe(403);
  });
});

describe("changing limits", () => {
  // [caller, own limits of an owned agent, own limits of an agent without an owner, company default and limit log]
  const TABLE = [
    ["owner", true, false, false],
    ["other", false, false, false],
    ["workspace admin", true, true, true],
    ["allow-listed", false, false, true],
    ["allow-listed without local accounts", false, true, true],
    ["agent key", false, false, false],
  ] as const;

  it.each(TABLE)("%s: owned agent %s, ownerless agent %s, company default and log %s", async (name, owned, ownerless, company) => {
    const caller = callers[name];
    state.caller = caller;
    for (const [agentUuid, allowed] of [[ownedAgent, owned], [ownerlessAgent, ownerless]] as const) {
      expect(await outcome(setAgentLimit(caller, agentUuid, LIMIT))).toBe(allowed ? "saved" : 403);
      expect(await overrides()).toBe(allowed ? 1 : 0);
      expect(await outcome(clearAgentLimit(caller, agentUuid))).toBe(allowed ? "saved" : 403);
      expect(await overrides()).toBe(0);
    }
    expect(await outcome(setCompanyDefault(caller, LIMIT))).toBe(company ? "saved" : 403);
    expect(await defaults()).toBe(company ? 1 : 0);
    expect(await status(activity)).toBe(company ? 200 : 403);
  });

  it.each(TABLE)("%s through the page's action: owned agent %s, ownerless agent %s, company default %s", async (name, owned, ownerless, company) => {
    state.caller = callers[name];
    for (const [agentUuid, allowed] of [[ownedAgent, owned], [ownerlessAgent, ownerless]] as const) {
      // Someone who may change neither limit of an agent may not see the agent either.
      const read = await sessionLimits(agentUuid);
      if (!allowed && !company) expect(read).toBeNull();
      else expect(read).toMatchObject({
        effective: allowed ? { source: "builtin" } : null, company: company ? { source: "builtin" } : null,
      });
      const saved = await sessionLimits(agentUuid, { kind: "agent", value: LIMIT });
      expect(saved?.effective?.source ?? null).toBe(allowed ? "override" : null);
      expect(await overrides()).toBe(allowed ? 1 : 0);

      // Someone else's limit stays when the caller may not clear it.
      if (!allowed) await setAgentLimit(callers["workspace admin"], agentUuid, LIMIT);
      const cleared = await sessionLimits(agentUuid, { kind: "clear" });
      expect(cleared?.effective?.source ?? null).toBe(allowed ? "builtin" : null);
      expect(await overrides()).toBe(allowed ? 0 : 1);
      if (!allowed) await clearAgentLimit(callers["workspace admin"], agentUuid);
    }
    const saved = await sessionLimits(ownedAgent, { kind: "company", value: LIMIT });
    expect(saved?.company).toEqual(company ? { ...LIMIT, source: "default" } : undefined);
    expect(await defaults()).toBe(company ? 1 : 0);
  });
});

describe("changing schedules", () => {
  const input = () => ({ projectUuid, name: "New", cron: "0 7 * * *", timezone: "UTC", assigneeUuid: ownedAgent, template });

  it.each(["owner", "other", "workspace admin", "agent key"])("refuses it to: %s, also in a project they can edit", async (name) => {
    state.caller = callers[name];
    for (const [handler, uuid, method, body] of [
      [createSchedule, "", "POST", input()], [updateSchedule, scheduleUuid, "PATCH", { name: "Renamed" }],
      [pauseSchedule, scheduleUuid, "POST", undefined], [runSchedule, scheduleUuid, "POST", undefined],
      [deleteSchedule, scheduleUuid, "DELETE", undefined],
      [createJob, "", "POST", { ...input(), cron: undefined, local: "2099-02-01T00:00" }],
    ] as const) expect(await status(handler, uuid, method, body)).toBe(403);
    expect(await db.schedule.findMany({ where: { companyUuid }, select: { name: true, enabled: true } })).toEqual([{ name: "Sweep", enabled: true }]);
    expect(await db.task.count({ where: { companyUuid } })).toBe(0);
    expect(await db.atJob.count({ where: { companyUuid } })).toBe(1);
  });

  it("lets an allow-listed user change them, but only in a project they can edit", async () => {
    state.caller = callers["allow-listed"];
    expect(await status(updateSchedule, scheduleUuid, "PATCH", { name: "Renamed" })).toBe(200);
    expect(await status(createSchedule, "", "POST", input())).toBe(200);
    const hidden = (await db.project.create({ data: { companyUuid, name: "Private", visibility: "private" } })).uuid;
    expect(await status(createSchedule, "", "POST", { ...input(), projectUuid: hidden })).toBeGreaterThanOrEqual(403);
    expect(await db.schedule.count({ where: { companyUuid } })).toBe(2);
  });
});
