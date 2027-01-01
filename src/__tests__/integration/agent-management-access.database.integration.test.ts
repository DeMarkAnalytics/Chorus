/**
 * Who may manage an agent, its keys and its sessions, through every REST route and server action,
 * on a real PostgreSQL. Use ONLY an isolated test database with the current schema:
 * RESEARCH_DATABASE_URL=postgresql://postgres@127.0.0.1:5461/postgres \
 * pnpm exec vitest run src/__tests__/integration/agent-management-access.database.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn() }, controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import * as agentsRoute from "@/app/api/agents/route";
import * as agentRoute from "@/app/api/agents/[uuid]/route";
import * as agentSessionsRoute from "@/app/api/agents/[uuid]/sessions/route";
import * as keysRoute from "@/app/api/api-keys/route";
import * as keyRoute from "@/app/api/api-keys/[uuid]/route";
import * as sessionRoute from "@/app/api/sessions/[uuid]/route";
import * as settings from "@/app/(dashboard)/settings/actions";
import { registerSessionTools } from "@/mcp/tools/session";
import { manageableAgents } from "@/lib/agent-management";
import { closeSession, reopenSession } from "@/services/session.service";

const url = process.env.RESEARCH_DATABASE_URL;

type Ids = { agent: string; key: string; open: string; closed: string };
type Result = { ok: boolean; answer: unknown };

const request = (method: string, body?: unknown) => new NextRequest("http://localhost/api", {
  method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
});
const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
async function rest(response: Promise<Response>): Promise<Result> {
  const res = await response;
  return { ok: res.ok, answer: { status: res.status, body: await res.json() } };
}
async function action(result: Promise<{ success: boolean }>): Promise<Result> {
  const answer = await result;
  return { ok: answer.success, answer };
}

const NOT_FOUND = { status: 404 };
const CREATE_KEY = "REST create key";
const paths: [name: string, run: (ids: Ids) => Promise<Result>, refusal: object][] = [
  [CREATE_KEY, (i) => rest(keysRoute.POST(request("POST", { agentUuid: i.agent }), params({}))), NOT_FOUND],
  ["REST revoke key", (i) => rest(keyRoute.DELETE(request("DELETE"), params({ uuid: i.key }))), NOT_FOUND],
  ["REST read agent", (i) => rest(agentRoute.GET(request("GET"), params({ uuid: i.agent }))), NOT_FOUND],
  ["REST edit agent", (i) => rest(agentRoute.PATCH(request("PATCH", { name: "New", roles: ["pm_agent"] }), params({ uuid: i.agent }))), NOT_FOUND],
  ["REST delete agent", (i) => rest(agentRoute.DELETE(request("DELETE"), params({ uuid: i.agent }))), NOT_FOUND],
  ["REST list sessions", (i) => rest(agentSessionsRoute.GET(request("GET"), params({ uuid: i.agent }))), NOT_FOUND],
  ["REST read session", (i) => rest(sessionRoute.GET(request("GET"), params({ uuid: i.open }))), NOT_FOUND],
  ["REST close session", (i) => rest(sessionRoute.PATCH(request("PATCH", { status: "closed" }), params({ uuid: i.open }))), NOT_FOUND],
  ["REST reopen session", (i) => rest(sessionRoute.PATCH(request("PATCH", { status: "active" }), params({ uuid: i.closed }))), NOT_FOUND],
  ["action edit agent", (i) => action(settings.updateAgentAction({ agentUuid: i.agent, name: "New", roles: ["pm_agent"] })), { error: "Agent not found" }],
  ["action delete key and agent", (i) => action(settings.deleteApiKeyAction(i.key)), { error: "API key not found" }],
  ["action list sessions", (i) => action(settings.getAgentSessionsAction(i.agent)), { error: "Agent not found" }],
  ["action close session", (i) => action(settings.closeSessionAction(i.open)), { error: "Session not found" }],
  ["action reopen session", (i) => action(settings.reopenSessionAction(i.closed)), { error: "Session not found" }],
];

describe.skipIf(!url)("agent management access — real PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let users: Record<"owner" | "member" | "admin" | "foreignAdmin" | "sso" | "ssoListed" | "localListed" | "unknownListed", UserAuthContext>;
  let owned: Ids;
  let ownerless: Ids;
  let builtIn: Ids;

  async function seedAgent(ownerUuid: string | null, builtInKind: string | null = null): Promise<Ids> {
    const agent = (await db.agent.create({
      data: { companyUuid, name: "Agent", ownerUuid, builtInKind, roles: ["developer_agent"], systemPrompt: "private prompt" },
    })).uuid;
    const key = (await db.apiKey.create({ data: { companyUuid, agentUuid: agent, keyHash: randomUUID(), keyPrefix: "cho_test" } })).uuid;
    const session = async (status: string) => (await db.agentSession.create({ data: { companyUuid, agentUuid: agent, name: status, status } })).uuid;
    return { agent, key, open: await session("active"), closed: await session("closed") };
  }
  const rows = () => Promise.all([
    db.agent.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.apiKey.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.agentSession.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
    db.agentSessionInterval.findMany({ where: { companyUuid }, orderBy: { id: "asc" } }),
  ]);
  async function expectRefused([, run, refusal]: (typeof paths)[number], ids: Ids) {
    const before = await rows();
    const refused = await run(ids);
    expect(refused.ok).toBe(false);
    expect(refused.answer).toMatchObject(refusal);
    expect(await rows()).toEqual(before);
    const unknown = { agent: randomUUID(), key: randomUUID(), open: randomUUID(), closed: randomUUID() };
    expect((await run(unknown)).answer).toEqual(refused.answer);
  }

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url });
    state.db = db = new PrismaClient({ adapter: new PrismaPg(pool) });
  });
  afterAll(async () => {
    await db.$disconnect();
    await pool.end();
  });

  beforeEach(async () => {
    companyUuid = (await db.company.create({ data: { name: `Management ${randomUUID()}`, localAuthEnabled: true } })).uuid;
    const foreign = (await db.company.create({ data: { name: `Foreign ${randomUUID()}`, localAuthEnabled: true } })).uuid;
    const user = async (company: string, extra: Partial<UserAuthContext>): Promise<UserAuthContext> => ({
      type: "user", companyUuid: company, localAuthEnabled: true, workspaceAdmin: false, ...extra,
      actorUuid: (await db.user.create({ data: { companyUuid: company, oidcSub: randomUUID() } })).uuid,
    });
    users = {
      owner: await user(companyUuid, {}),
      member: await user(companyUuid, {}),
      admin: await user(companyUuid, { workspaceAdmin: true }),
      foreignAdmin: await user(foreign, { workspaceAdmin: true }),
      sso: await user(companyUuid, { localAuthEnabled: false }),
      ssoListed: await user(companyUuid, { localAuthEnabled: false }),
      localListed: await user(companyUuid, {}),
      unknownListed: await user(companyUuid, { localAuthEnabled: undefined }),
    };
    const listed = [users.ssoListed, users.localListed, users.unknownListed];
    vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", listed.map((auth) => auth.actorUuid).join(","));
    owned = await seedAgent(users.owner.actorUuid);
    ownerless = await seedAgent(null);
    builtIn = await seedAgent(null, "external");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  describe.each(paths)("%s", (...path) => {
    const [name, run] = path;

    it("works for the owner", async () => {
      state.auth = users.owner;
      expect(await run(owned)).toMatchObject({ ok: true });
    });
    it.each(["admin", "ssoListed"] as const)("works for %s on their own agent", async (caller) => {
      state.auth = users[caller];
      expect(await run(await seedAgent(users[caller].actorUuid))).toMatchObject({ ok: true });
    });
    it("is not found for another member, with no write", async () => {
      state.auth = users.member;
      await expectRefused(path, owned);
      await expectRefused(path, ownerless);
    });
    it("is not found for another company's admin, with no write", async () => {
      state.auth = users.foreignAdmin;
      await expectRefused(path, owned);
      await expectRefused(path, ownerless);
    });
    it("follows the admin rule on another user's agent", async () => {
      state.auth = users.admin;
      if (name === CREATE_KEY) await expectRefused(path, owned);
      else expect(await run(owned)).toMatchObject({ ok: true });
    });
    it("works for an admin on an agent without an owner", async () => {
      state.auth = users.admin;
      expect(await run(ownerless)).toMatchObject({ ok: true });
    });
    it("without local accounts, lets an allow-listed user manage an agent without an owner", async () => {
      state.auth = users.ssoListed;
      await expectRefused(path, owned);
      if (name === CREATE_KEY) await expectRefused(path, ownerless);
      else expect(await run(ownerless)).toMatchObject({ ok: true });
    });
    it.each(["sso", "localListed", "unknownListed"] as const)("gives %s nothing extra", async (caller) => {
      state.auth = users[caller];
      await expectRefused(path, owned);
      await expectRefused(path, ownerless);
    });
    it("without local accounts and with the list unset, refuses an agent without an owner", async () => {
      vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", undefined);
      state.auth = users.ssoListed;
      await expectRefused(path, ownerless);
    });
    it.each(["admin", "ssoListed", "member"] as const)("keeps the built-in agent off limits to %s", async (caller) => {
      state.auth = users[caller];
      await expectRefused(path, builtIn);
    });
  });

  const reads = paths.filter(([name]) => /list sessions/.test(name));
  const closeClosed: (typeof paths)[number][] = paths.filter(([name]) => /close session/.test(name))
    .map(([name, run, refusal]) => [`${name}, already closed`, (i) => run({ ...i, open: i.closed }), refusal]);
  it.each([...reads, ...closeClosed])("%s shows no session when the owner changes after the check", async (_name, run) => {
    state.auth = users.owner;
    const before = await run(owned);
    expect(before.ok).toBe(true);
    const beforeRead = async <A, R>({ args, query }: { args: A; query: (args: A) => Promise<R> }) => {
      await db.agent.updateMany({ where: { uuid: owned.agent }, data: { ownerUuid: users.member.actorUuid } });
      return query(args);
    };
    state.db = db.$extends({ query: { agentSession: { findMany: beforeRead, findUniqueOrThrow: beforeRead } } });
    try {
      const after = await run(owned).catch(() => ({ ok: false, answer: null }));
      expect(JSON.stringify(after.answer)).not.toContain(owned.open);
      expect(JSON.stringify(after.answer)).not.toContain(owned.closed);
      expect(after).not.toEqual(before);
    } finally {
      state.db = db;
    }
  });

  // One query checks the owner and reads, so a change just before it is seen.
  it.each(paths.filter(([name]) => /read session/.test(name)))("%s refuses a new owner's session and writes nothing", async (_name, run) => {
    state.auth = users.owner;
    const newOwner = users.member.actorUuid;
    const before = await rows();
    expect(await run(owned)).toMatchObject({ ok: true });
    expect(await rows()).toEqual(before);
    state.db = db.$extends({ query: { agentSession: { findFirst: async ({ args, query }) => {
      await db.agent.updateMany({ where: { uuid: owned.agent }, data: { ownerUuid: newOwner } });
      return query(args);
    } } } });
    try {
      expect(await run(owned)).toMatchObject({ ok: false });
    } finally {
      state.db = db;
    }
    expect((await rows()).slice(1)).toEqual(before.slice(1));
  });

  // Deletion holds a lock on the agent instead, so its check cannot go stale.
  const writes = paths.filter(([name]) => /create|revoke|edit|close|reopen/.test(name));
  it.each(writes)("%s writes nothing when the owner changes after the check", async (_name, run) => {
    state.auth = users.owner;
    const newOwner = users.member.actorUuid;
    const beforeWrite = async <A, R>({ args, query }: { args: A; query: (args: A) => Promise<R> }) => {
      await db.agent.updateMany({ where: { uuid: owned.agent }, data: { ownerUuid: newOwner } });
      return query(args);
    };
    const [agents, ...rest] = await rows();
    state.db = db.$extends({ query: {
      agent: { update: beforeWrite }, apiKey: { create: beforeWrite, update: beforeWrite }, agentSession: { update: beforeWrite },
    } });
    try {
      expect(await run(owned).catch(() => ({ ok: false }))).toMatchObject({ ok: false });
    } finally {
      state.db = db;
    }
    expect(await rows()).toEqual([
      agents.map((agent) => agent.uuid === owned.agent ? { ...agent, ownerUuid: newOwner } : agent), ...rest,
    ]);
  });

  it("lists only the keys the user may manage", async () => {
    const list = async (auth: UserAuthContext) => {
      state.auth = auth;
      const { answer } = await rest(keysRoute.GET(request("GET"), params({})));
      const { data, meta } = (answer as { body: { data: { uuid: string }[]; meta: { total: number } } }).body;
      expect(meta.total).toBe(data.length);
      return data.map((key) => key.uuid).sort();
    };
    expect(await list(users.owner)).toEqual([owned.key]);
    expect(await list(users.member)).toEqual([]);
    expect(await list(users.admin)).toEqual([owned.key, ownerless.key].sort());
    expect(await list(users.ssoListed)).toEqual([ownerless.key]);
    expect(await list(users.sso)).toEqual([]);
    expect(await list(users.foreignAdmin)).toEqual([]);
  });

  it("checks the caller's agents inside the shared session services too", async () => {
    const agents = manageableAgents(users.member);
    const before = await rows();
    await expect(closeSession(companyUuid, owned.closed, agents)).rejects.toThrow("Session not found");
    await expect(reopenSession(companyUuid, owned.closed, agents)).rejects.toThrow("Session not found");
    expect(await rows()).toEqual(before);
  });

  it("creates a key that belongs to the owner's agent", async () => {
    state.auth = users.owner;
    const { answer } = await rest(keysRoute.POST(request("POST", { agentUuid: owned.agent, name: " Laptop " }), params({})));
    const { data } = (answer as { body: { data: { uuid: string; key: string; agent: unknown } } }).body;
    expect(data.key).toMatch(/^cho_/);
    expect(data.agent).toEqual({ uuid: owned.agent, name: "Agent", roles: ["developer_agent"] });
    expect(await db.apiKey.findUnique({ where: { uuid: data.uuid } })).toMatchObject({ companyUuid, agentUuid: owned.agent, name: "Laptop", revokedAt: null });
  });

  it("refuses an agent ID that is not a string", async () => {
    state.auth = users.owner;
    const { answer } = await rest(keysRoute.POST(request("POST", { agentUuid: { not: "" } }), params({})));
    expect(answer).toMatchObject({ status: 422 });
    expect(await db.apiKey.count({ where: { companyUuid } })).toBe(3);
  });

  it("keeps the company-wide agent list for every member, without system prompts", async () => {
    state.auth = users.member;
    const { answer } = await rest(agentsRoute.GET(request("GET"), params({})));
    const { data } = (answer as { body: { data: Record<string, unknown>[] } }).body;
    expect(data.map((agent) => agent.uuid).sort()).toEqual([owned.agent, ownerless.agent].sort());
    expect(data.find((agent) => agent.uuid === owned.agent)).toMatchObject({
      name: "Agent", roles: ["developer_agent"], ownerUuid: users.owner.actorUuid, apiKeyCount: 1,
    });
    expect(JSON.stringify(data)).not.toContain("private prompt");
  });

  it("keeps an agent's access to its own sessions, and only those, through MCP", async () => {
    type Reply = { isError?: boolean; content: { text: string }[] };
    const tools = new Map<string, (args: object) => Promise<Reply>>();
    const server = { registerTool: (name: string, _config: unknown, handler: (args: object) => Promise<Reply>) => tools.set(name, handler) };
    const auth: AgentAuthContext = { type: "agent", companyUuid, actorUuid: owned.agent, roles: ["developer_agent"], permissions: [], agentName: "Agent" };
    registerSessionTools(server as never, auth);
    const call = (name: string, args: object) => tools.get(name)!(args);

    expect(JSON.parse((await call("chorus_list_sessions", { page: 1, pageSize: 20 })).content[0].text).total).toBe(2);
    expect(JSON.parse((await call("chorus_get_session", { sessionUuid: owned.open })).content[0].text).uuid).toBe(owned.open);
    expect(JSON.parse((await call("chorus_close_session", { sessionUuid: owned.open })).content[0].text).status).toBe("closed");
    expect(JSON.parse((await call("chorus_reopen_session", { sessionUuid: owned.open })).content[0].text).status).toBe("active");

    const before = await rows();
    for (const name of ["chorus_close_session", "chorus_reopen_session"]) {
      expect(await call(name, { sessionUuid: ownerless.open })).toMatchObject({ isError: true });
    }
    expect(await rows()).toEqual(before);
  });
});
