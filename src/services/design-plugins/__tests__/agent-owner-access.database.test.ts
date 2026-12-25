import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, user: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.user }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { createAgentAndKeyAction, getApiKeysAction, getOwnDesignPermissionsAction, updateAgentAction } from "@/app/(dashboard)/settings/actions";
import { PUT as putCredential } from "@/app/api/design/credentials/[providerId]/route";
import { DELETE as unlink } from "@/app/api/design/links/[uuid]/route";
import { POST as openSession } from "@/app/api/design/links/[uuid]/session/route";
import { POST as snapshot } from "@/app/api/design/links/[uuid]/snapshot/route";
import { POST as createFile } from "@/app/api/design/links/create/route";
import { GET as listLinks, POST as link } from "@/app/api/design/links/route";
import { GET as readAgent, PATCH as editAgent } from "@/app/api/agents/[uuid]/route";
import { GET as listAgents, POST as createAgent } from "@/app/api/agents/route";
import { POST as mcp } from "@/app/api/mcp/route";
import { generateApiKey } from "@/lib/api-key";
import { getAuthContext } from "@/lib/auth";
import { assignedPermissions } from "@/lib/authz/permissions";
import { ALL_PERMISSIONS } from "@/lib/authz/types";
import { streamCredential, validateStreamCredential } from "@/lib/stream-credentials";
import { createUserAccessToken } from "@/lib/user-session";
import { getAssignableAgents } from "../../agent.service";
import { listAgentTeamCandidates } from "../../agent-team.service";
import { buildCheckinResponse } from "../../checkin.service";
import { setOwnCredential } from "../credential.service";
import { listDesignerCandidates } from "../project-design.service";
import { startDatabase } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

type Role = { workspaceAdmin?: boolean; designer?: boolean };
type Agent = { uuid: string; key: string };

const WRITE_TOOLS = ["chorus_design_create", "chorus_design_link", "chorus_design_open_session", "chorus_design_snapshot", "chorus_design_unlink"];
const READ_TOOLS = ["chorus_design_list_assets", "chorus_design_list_links", "chorus_design_list_providers"];

// Real API keys through the real routes: only the database is in memory and the signed-in person is set by hand.
describe("an agent's design access follows its owner's", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(() => { resetWorld(); fakeProvider(); });

  async function world(authType: "local" | "oidc" = "local") {
    const local = authType === "local";
    const { uuid: companyUuid } = await db.company.create({ data: { name: "c", localAuthEnabled: local, oidcEnabled: !local } });
    const newOwner = async (role: Role = {}): Promise<UserAuthContext> => {
      const user = await db.user.create({ data: { companyUuid, oidcSub: crypto.randomUUID(), name: "Owner", authType, ...role } });
      return { type: "user", companyUuid, actorUuid: user.uuid, authType, workspaceAdmin: local && user.workspaceAdmin, designer: user.designer, localAuthEnabled: local };
    };
    const creator = await newOwner();
    const { uuid: projectUuid } = await db.project.create({ data: { companyUuid, name: "p", visibility: "public", createdByUuid: creator.actorUuid } });
    const { uuid: proposalUuid } = await db.proposal.create({ data: {
      companyUuid, projectUuid, title: "t", inputType: "manual", inputUuids: [], createdByUuid: creator.actorUuid, createdByType: "user",
    } });
    await db.designPluginConfig.create({ data: { companyUuid, providerId: "fake", enabled: true, config: {}, updatedByUuid: creator.actorUuid } });
    const { uuid: linkUuid } = await db.designLink.create({ data: {
      companyUuid, projectUuid, proposalUuid, providerId: "fake", externalId: "seed", kind: "frame", url: "https://fake-design.example/frame/seed", createdByUuid: creator.actorUuid,
    } });

    const editor = async (role: Role = {}) => {
      const owner = await newOwner(role);
      await db.projectMember.create({ data: { companyUuid, projectUuid, userUuid: owner.actorUuid, role: "editor" } });
      return owner;
    };
    // The tools need a token from the design tool, so every agent has one: only its permissions differ.
    const giveToken = (actorUuid: string) => setOwnCredential(
      { type: "agent", companyUuid, actorUuid, roles: [], permissions: ["design:admin"], agentName: "" } as AgentAuthContext, "fake", { token: "secret", scope: "write" });
    /** Written straight to the database, with a key. */
    const storedAgent = async (ownerUuid: string | null, roles: string[], permissions = assignedPermissions(roles)): Promise<Agent> => {
      const { uuid } = await db.agent.create({ data: { companyUuid, ownerUuid, name: "Agent", roles, permissions } });
      const { key, hash, prefix } = generateApiKey();
      await db.apiKey.create({ data: { companyUuid, agentUuid: uuid, keyHash: hash, keyPrefix: prefix } });
      await giveToken(uuid);
      return { uuid, key };
    };
    const rows = async () => ({
      links: await db.designLink.findMany({ where: { companyUuid }, orderBy: { uuid: "asc" } }),
      snapshots: await db.designSnapshot.count({ where: { link: { companyUuid } } }),
      credentials: await db.designCredential.count({ where: { companyUuid } }),
    });
    return { companyUuid, projectUuid, proposalUuid, linkUuid, editor, storedAgent, giveToken, rows };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const request = (key: string, method: string, body?: unknown, path = "") => new NextRequest(`http://chorus.test/api${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
  async function rpc(key: string, method: string, rpcParams: unknown) {
    const response = await mcp(request(key, "POST", { jsonrpc: "2.0", id: 1, method, params: rpcParams }));
    const text = await response.text();
    return JSON.parse(text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? text);
  }
  const tools = async (key: string): Promise<string[]> =>
    (await rpc(key, "tools/list", {})).result.tools.map((tool: { name: string }) => tool.name).filter((name: string) => name.startsWith("chorus_design_")).sort();
  const callTool = async (key: string, name: string, args: unknown) => {
    const { result, error } = await rpc(key, "tools/call", { name, arguments: args });
    return error || result.isError ? JSON.stringify(error ?? result.content) : "ok";
  };

  const status = async (response: Promise<Response>) => (await response).status;
  const restWrites = (w: World, key: string) => ({
    link: () => status(link(request(key, "POST", { proposalUuid: w.proposalUuid, providerId: "fake", url: "https://fake-design.example/frame/f1" }), params({}))),
    create: () => status(createFile(request(key, "POST", { proposalUuid: w.proposalUuid, providerId: "fake", title: "New" }), params({}))),
    snapshot: () => status(snapshot(request(key, "POST"), params({ uuid: w.linkUuid }))),
    session: () => status(openSession(request(key, "POST"), params({ uuid: w.linkUuid }))),
    unlink: () => status(unlink(request(key, "DELETE"), params({ uuid: w.linkUuid }))),
  });
  const toolWrites = (w: World): [string, unknown][] => [
    ["chorus_design_link", { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "https://fake-design.example/frame/f2" }],
    ["chorus_design_create", { proposalUuid: w.proposalUuid, providerId: "fake", title: "New" }],
    ["chorus_design_snapshot", { linkUuid: w.linkUuid }],
    ["chorus_design_open_session", { linkUuid: w.linkUuid }],
    ["chorus_design_unlink", { linkUuid: w.linkUuid }],
  ];
  const saveToken = (key: string) => status(putCredential(
    request(key, "PUT", { token: "secret", scope: "write" }), params({ providerId: "fake" })));
  const list = (w: World, key: string) => status(listLinks(request(key, "GET", undefined, `?proposalUuid=${w.proposalUuid}`), params({})));

  async function expectReadOnly(w: World, key: string) {
    const before = await w.rows();
    for (const [name, write] of Object.entries(restWrites(w, key))) expect(await write(), name).toBe(403);
    expect(await saveToken(key)).toBe(403);
    expect(await tools(key)).toEqual(READ_TOOLS);
    for (const [name, args] of toolWrites(w)) expect(await callTool(key, name, args), name).toMatch(/not found/);
    expect(await list(w, key)).toBe(200);
    expect(await w.rows()).toEqual(before);
  }
  async function expectWrites(w: World, key: string) {
    const { unlink: remove, ...writes } = restWrites(w, key);
    for (const [name, write] of Object.entries(writes)) expect(await write(), name).toBeLessThan(300);
    expect(await tools(key)).toEqual([...WRITE_TOOLS, ...READ_TOOLS].sort());
    for (const [name, args] of toolWrites(w).slice(0, 4)) expect(await callTool(key, name, args), name).toBe("ok");
    expect(await remove()).toBe(200);
    expect(await db.designLink.count({ where: { uuid: w.linkUuid } })).toBe(0);
    expect((await w.rows()).links.length).toBeGreaterThanOrEqual(3);
  }

  describe("an owner who can only view designs", () => {
    it.each([
      ["admin_agent", undefined], ["admin", undefined], ["designer_agent", undefined], ["designer", undefined], ["developer_agent", ["design:admin"]], ["pm_agent", [...ALL_PERMISSIONS]],
    ])("gives a stored %s agent view access", async (role, permissions) => {
      const w = await world();
      const { key } = await w.storedAgent((await w.editor()).actorUuid, [role], permissions);
      await expectReadOnly(w, key);
    });

    it("gives an agent created in Settings view access, before and after an edit", async () => {
      const w = await world();
      state.user = await w.editor();
      const made = await createAgentAndKeyAction({ name: "New", roles: ["designer_agent"], persona: null });
      await w.giveToken(made.agentUuid!);
      await expectReadOnly(w, made.key!);

      expect(await updateAgentAction({ agentUuid: made.agentUuid!, roles: ["admin_agent"], permissions: ["design:admin"] })).toEqual({ success: true });
      await expectReadOnly(w, made.key!);
      // What was asked for stays stored, so a later change of the owner's role takes effect.
      expect(await db.agent.findUnique({ where: { uuid: made.agentUuid! }, select: { permissions: true } })).toEqual({ permissions: ["design:admin"] });
    });

    it("reports that access in the agents API and the agent pickers", async () => {
      const w = await world();
      const owner = await w.editor();
      await db.user.update({ where: { uuid: owner.actorUuid }, data: { sessionVersion: 1 } });
      vi.stubEnv("NEXTAUTH_SECRET", "test-secret");
      const token = await createUserAccessToken({
        type: "user", userUuid: owner.actorUuid, companyUuid: w.companyUuid, email: "o@test.local", oidcSub: "o", authType: "local", sessionVersion: 1,
      });
      const design = (agent: { effectivePermissions: string[] }) => agent.effectivePermissions.filter((p) => p.startsWith("design:"));
      const data = async (response: Promise<Response>) => (await (await response).json()).data;

      const made = await data(createAgent(request(token, "POST", { name: "New", roles: ["admin_agent"] }), params({})));
      expect(design(made)).toEqual(["design:read"]);
      expect(made.permissions).toEqual(["design:admin"]);
      expect(design(await data(readAgent(request(token, "GET"), params({ uuid: made.uuid }))))).toEqual(["design:read"]);
      expect((await data(listAgents(request(token, "GET"), params({})))).map(design)).toEqual([["design:read"]]);
      expect(design(await data(editAgent(request(token, "PATCH", { roles: ["designer_agent"] }), params({ uuid: made.uuid }))))).toEqual(["design:read"]);

      expect((await listAgentTeamCandidates(owner)).map(design)).toEqual([["design:read"]]);
      expect(await getAssignableAgents(w.companyUuid, "design:write")).toEqual([]);
      expect(await getAssignableAgents(w.companyUuid, "task:write")).toHaveLength(1);
    });

    it("shows that access in Settings and in the check-in", async () => {
      const w = await world();
      const owner = await w.editor();
      const { key } = await w.storedAgent(owner.actorUuid, ["admin_agent"]);
      state.user = owner;
      const design = (permissions: string[]) => permissions.filter((p) => p.startsWith("design:"));
      const shown = (await getApiKeysAction()).data![0];
      expect(design(shown.effectivePermissions)).toEqual(["design:read"]);
      expect(shown.effectivePermissions).toHaveLength(16);
      expect(await getOwnDesignPermissionsAction()).toEqual(["design:read"]);

      const auth = (await getAuthContext(request(key, "GET")))!;
      const { agent } = await buildCheckinResponse(auth);
      expect(agent.permissions).toMatchObject({ design: ["read"], proposal: ["read", "write", "admin"] });
      expect(agent.owner).toEqual({ uuid: owner.actorUuid, name: "Owner", email: null });
    });
  });

  describe("owners with more design access", () => {
    it.each([
      ["a designer", { designer: true }, "designer_agent"],
      ["a designer", { designer: true }, "admin_agent"],
      ["a workspace admin", { workspaceAdmin: true }, "designer_agent"],
      ["a workspace admin", { workspaceAdmin: true }, "admin_agent"],
    ])("%s's agent can change designs (%j, %s)", async (_, role, preset) => {
      const w = await world();
      const { key } = await w.storedAgent((await w.editor(role)).actorUuid, [preset]);
      await expectWrites(w, key);
      // Only a workspace admin has design:admin to pass on.
      const ownsAll = "workspaceAdmin" in role && preset === "admin_agent";
      expect(await saveToken(key)).toBe(ownsAll ? 200 : 403);
    });

    it("adds nothing the agent does not have itself", async () => {
      const w = await world();
      const { actorUuid } = await w.editor({ workspaceAdmin: true, designer: true });
      await expectReadOnly(w, (await w.storedAgent(actorUuid, ["developer_agent"])).key);
      expect(await tools((await w.storedAgent(actorUuid, ["pm_agent"], [])).key)).toEqual([]);
    });
  });

  it("follows the owner's role as it changes, without touching the agent", async () => {
    const w = await world();
    const { actorUuid } = await w.editor();
    const { uuid, key } = await w.storedAgent(actorUuid, ["designer_agent"]);
    const before = await db.agent.findUniqueOrThrow({ where: { uuid } });
    const setOwner = (role: Role) => db.user.update({ where: { uuid: actorUuid }, data: role });
    const candidates = async () => (await listDesignerCandidates(w.companyUuid)).map((agent) => agent.uuid);
    const valid = (auth: AgentAuthContext) => validateStreamCredential(auth, streamCredential(auth)!);

    expect(await candidates()).toEqual([]);
    await setOwner({ designer: true });
    expect(await candidates()).toEqual([uuid]);
    expect(await restWrites(w, key).snapshot()).toBe(201);
    const open = (await getAuthContext(request(key, "GET"))) as AgentAuthContext;
    expect(await valid(open)).toBe(true);

    await setOwner({ designer: false });
    expect(await candidates()).toEqual([]);
    expect(await valid(open)).toBe(false);
    await expectReadOnly(w, key);
    expect(await valid((await getAuthContext(request(key, "GET"))) as AgentAuthContext)).toBe(true);
    expect(await db.agent.findUniqueOrThrow({ where: { uuid } })).toEqual(before);
  });

  it("lets an agent without an owner view designs if it has design:read itself", async () => {
    const w = await world();
    await expectReadOnly(w, (await w.storedAgent(null, ["admin_agent"])).key);
    expect(await tools((await w.storedAgent(null, ["admin_agent"], [])).key)).toEqual([]);
  });

  describe("without local accounts", () => {
    it.each([{}, { workspaceAdmin: true }])("gives the agent of an owner who is no designer view access (%j)", async (role) => {
      const w = await world("oidc");
      await expectReadOnly(w, (await w.storedAgent((await w.editor(role)).actorUuid, ["admin_agent"])).key);
    });

    it("lets the agent of a designer change designs", async () => {
      const w = await world("oidc");
      await expectWrites(w, (await w.storedAgent((await w.editor({ designer: true })).actorUuid, ["admin_agent"])).key);
    });
  });
});
