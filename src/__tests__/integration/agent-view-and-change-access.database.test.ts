// Who may view the agent pages and Schedules and who may change what, by direct calls on a real database.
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
async function status(handler: unknown, uuid = "", method = "GET", body?: unknown, search = "") {
  const request = new NextRequest(`http://localhost/api${search}`, {
    method, headers: { Origin: "http://localhost" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await (handler as Handler)(request, { params: Promise.resolve({ uuid } as never) })).status;
}
/** "saved", or the refusal's HTTP status. */
const outcome = (write: Promise<unknown>) => write.then(() => "saved", (error: { status?: number }) => error.status ?? String(error));
const overrides = () => db.agentSessionLimit.count({ where: { companyUuid, agentUuid: { not: null } } });
const defaults = () => db.agentSessionLimit.count({ where: { companyUuid, agentUuid: null } });

const PEOPLE = ["owner", "other", "workspace admin", "allow-listed", "allow-listed without local accounts"];

describe("viewing", () => {
  it.each(PEOPLE)("shows the agents, an agent's page and Schedules to: %s", async (name) => {
    state.caller = callers[name];
    expect(await status(dashboard)).toBe(200);
    expect(await status(capabilities, ownedAgent)).toBe(200);
    expect(await status(queue, ownedAgent)).toBe(200);
    expect((await AgentPage({ params: Promise.resolve({ uuid: ownedAgent }) })).props).toMatchObject({ name: "Owned" });
    for (const [handler, uuid] of [[listSchedules], [getSchedule, scheduleUuid], [history, scheduleUuid], [listJobs], [getJob, jobUuid]] as const) {
      expect(await status(handler, uuid)).toBe(200);
    }
  });

  it("refuses an agent key everywhere", async () => {
    state.caller = callers["agent key"];
    for (const [handler, uuid] of [
      [dashboard], [capabilities, ownedAgent], [queue, ownedAgent], [activity],
      [listSchedules], [getSchedule, scheduleUuid], [history, scheduleUuid], [listJobs], [getJob, jobUuid],
    ] as const) expect(await status(handler, uuid)).toBe(403);
    await expect(AgentPage({ params: Promise.resolve({ uuid: ownedAgent }) })).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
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
      expect(await sessionLimits(agentUuid)).toMatchObject({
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
