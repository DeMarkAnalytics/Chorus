// The server side while swarm is off. Everything here uses the real constant.
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_PERMISSIONS } from "@/lib/authz/types";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => {
  const queries: string[] = [];
  const model = (name: string) => new Proxy({}, {
    get: (_target, method) => async () => {
      queries.push(`${name}.${String(method)}`);
      if (name === "agentTeam" && method === "findFirst") return { uuid: "team", members: [] };
      return String(method).startsWith("find") && !String(method).startsWith("findMany") ? null : [];
    },
  });
  const prisma: object = new Proxy({}, {
    get: (_target, name) => name === "$transaction"
      ? async (work: (client: object) => unknown) => { queries.push("$transaction"); return work(prisma); }
      : model(String(name)),
  });
  return { queries, prisma, auth: vi.fn(), serverAuth: vi.fn() };
});
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getAuthContext: mocks.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.serverAuth }));

import { cancelSwarmPlanFromPending, confirmSwarmPlanFromPending } from "@/app/(dashboard)/pending/actions";
import { POST as createTeam } from "@/app/api/agent-teams/route";
import { POST as postMcp } from "@/app/api/mcp/route";
import { GET as getPending } from "@/app/api/pending/route";
import { SWARM_ENABLED } from "@/lib/swarm-enabled";
import { createAgentTeam, updateAgentTeam } from "@/services/agent-team.service";
import { parseSelfReport } from "@/services/daemon-connection.service";
import { enrichAgentLiveness, type Mentionable } from "@/services/mention.service";
import { PENDING_ITEM_TYPES, PENDING_TYPE_GROUPS, isPendingItemType } from "@/services/pending-actions.service";
import { saveProjectAgentTeam } from "@/services/project-agent-team.service";
import * as swarmRuns from "@/services/swarm-run.service";

const ID = "11111111-1111-4111-8111-111111111111";
const user: UserAuthContext = { type: "user", companyUuid: ID, actorUuid: ID };
const agent: AgentAuthContext = {
  type: "agent", companyUuid: ID, actorUuid: ID, ownerUuid: ID, agentName: "Clay", roles: [], permissions: [...ALL_PERMISSIONS],
};
const callers: [string, AuthContext][] = [["a person", user], ["an agent with every permission", agent]];

const API = join(process.cwd(), "src/app/api");
const routes = ["swarm-runs", "swarm-worker", "daemon/swarm-attempts", "daemon/swarm-workers", "ideas/[uuid]/team-context"]
  .flatMap((folder) => (readdirSync(join(API, folder), { recursive: true }) as string[])
    .filter((file) => /(^|\/)route\.ts$/.test(file) && !file.includes("__tests__"))
    .map((file) => relative(API, join(API, folder, file))))
  .sort();
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queries.length = 0;
});

it("is off", () => {
  expect(SWARM_ENABLED).toBe(false);
});

describe("swarm addresses", () => {
  it("finds every route", () => {
    expect(routes).toHaveLength(19);
  });

  it.each(routes)("%s answers 404 to everyone and reads nothing", async (file) => {
    const handlers = await import(/* @vite-ignore */ pathToFileURL(join(API, file)).href);
    const exported = METHODS.filter((method) => handlers[method]);
    expect(exported).not.toEqual([]);
    for (const method of exported) {
      for (const [, auth] of callers) {
        mocks.auth.mockResolvedValue(auth);
        const request = new NextRequest(`http://localhost/api/${file.replace("/route.ts", "")}?targetType=idea&targetUuid=${ID}`, {
          method, headers: { authorization: "Bearer key" }, ...(method === "GET" ? {} : { body: "{}" }),
        });
        const response = await handlers[method](request, { params: Promise.resolve({ uuid: ID }) });
        expect(response.status).toBe(404);
      }
    }
    expect(mocks.queries).toEqual([]);
  });
});

describe("a helper key", () => {
  const request = (path: string) => new NextRequest(`http://localhost${path}`, { method: "POST", headers: { authorization: `Bearer chw_${"x".repeat(43)}` }, body: "{}" });

  it("signs nobody in, and is not looked up", async () => {
    const { getAuthContext } = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
    expect(await getAuthContext(request("/api/swarm-worker/deliver"))).toBeNull();
    expect(mocks.queries).toEqual([]);
  });

  it("gets the same answer as any other wrong key from the agent tools", async () => {
    const response = await postMcp(request("/api/mcp"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Invalid API key format" });
    expect(mocks.queries).toEqual([]);
  });
});

describe("functions that create or start a run", () => {
  const plan = { mode: "readonly", goal: "g", workers: [{ goal: "a" }] };
  const target = { targetType: "idea", targetUuid: ID, idempotencyKey: ID };
  const calls: Record<string, (auth: AuthContext) => Promise<unknown>> = {
    proposePlan: (auth) => swarmRuns.proposePlan(auth, { ...target, plan }),
    startPlan: (auth) => swarmRuns.startPlan(auth, { ...target, plan }),
    requestRun: (auth) => swarmRuns.requestRun(auth, { ...target, request: { goal: "g" } }),
    launchRequestedRun: (auth) => swarmRuns.launchRequestedRun(auth, ID, plan),
    confirmPlan: (auth) => swarmRuns.confirmPlan(auth, ID, { planVersion: 1, idempotencyKey: ID }),
  };
  it.each(Object.entries(calls))("%s refuses before it reads anything", async (_name, call) => {
    for (const [, auth] of callers) await expect(call(auth)).rejects.toMatchObject({ swarmCode: "not_found", status: 404 });
    expect(mocks.queries).toEqual([]);
  });
});

describe("Team role worker", () => {
  const member = (role: string) => [{ role, agentUuid: ID }];

  it("is refused for a project's Team, and a role of ours is not", async () => {
    const save = (role: string) => saveProjectAgentTeam(user, ID, { templateUuid: ID, overrides: { [role]: [ID] } });
    await expect(save("worker")).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Invalid project team" });
    expect(mocks.queries).toEqual([]);
    await expect(save("lead")).rejects.not.toMatchObject({ message: "Invalid project team" });
    expect(mocks.queries).not.toEqual([]);
  });

  it("is refused for a default Team, and a role of ours is not", async () => {
    await expect(createAgentTeam(user, { name: "Team", members: member("worker") })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Validation failed" });
    mocks.auth.mockResolvedValue(user);
    const response = await createTeam(new NextRequest("http://localhost/api/agent-teams", { method: "POST", body: JSON.stringify({ name: "Team", members: member("worker") }) }));
    expect(response.status).toBe(422);
    expect(mocks.queries).toEqual([]);
    await expect(createAgentTeam(user, { name: "Team", members: member("lead") })).rejects.toMatchObject({ message: "Invalid team members" });
    await expect(updateAgentTeam(user, ID, { members: member("worker") })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: "Validation failed" });
    await expect(updateAgentTeam(user, ID, { members: member("lead") })).rejects.toMatchObject({ message: "Invalid team members" });
  });
});

describe("Pending", () => {
  it("has no swarm type, and refuses it as a filter", async () => {
    expect([...PENDING_ITEM_TYPES, ...Object.values(PENDING_TYPE_GROUPS).flat()].filter((type) => type.includes("swarm"))).toEqual([]);
    expect(isPendingItemType("swarm_plan_pending")).toBe(false);
    mocks.auth.mockResolvedValue(user);
    const response = await getPending(new NextRequest("http://localhost/api/pending?type=swarm_plan_pending"), { params: Promise.resolve({}) });
    expect(response.status).toBe(400);
  });

  it("neither confirms nor cancels a plan", async () => {
    mocks.serverAuth.mockResolvedValue(user);
    expect(await confirmSwarmPlanFromPending(ID, "1", ID)).toEqual({ success: false, code: "stale" });
    expect(await cancelSwarmPlanFromPending(ID, "1")).toEqual({ success: false, code: "stale" });
    expect(mocks.queries).toEqual([]);
  });
});

it("counts an agent's work without asking for swarm attempts", async () => {
  const entries: Mentionable[] = [{ uuid: ID, name: "Clay", type: "agent" }];
  await enrichAgentLiveness(ID, entries);
  expect(entries[0]).toMatchObject({ online: false, activeCount: 0 });
  expect(mocks.queries).toEqual(["daemonConnection.findMany", "daemonExecution.groupBy"]);
});

it("keeps no swarm fields of a machine, also when another client sends them", () => {
  const sent = { clientType: "claude_code", host: "h", cwd: "/r", capabilities: "swarmWorker", gitCommonDir: "/r/.git" };
  expect(parseSelfReport(new URLSearchParams(sent))).toMatchObject({ host: "h", cwd: "/r", capabilities: [] });
});
