// Which agents the Agents dashboard shows, on a real database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { UserAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const viewer = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => viewer.auth }));

describe("agents on the dashboard", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>> | undefined;
  let service: typeof import("../agent-dashboard.service");
  let w: World;
  let admin: UserAuthContext;
  let riker: string;
  let unowned: string;
  let externalComms: string;

  beforeAll(async () => {
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    service = await import("../agent-dashboard.service");
    w = await createWorld(db);
    admin = { ...w.person, workspaceAdmin: true };
    viewer.auth = admin;
    riker = (await w.newAgent("Riker", ["developer_agent"])).actorUuid;
    unowned = (await db.agent.create({ data: { companyUuid: w.companyUuid, name: "Slack", roles: ["developer_agent"] } })).uuid;
    externalComms = (await db.agent.create({
      data: { companyUuid: w.companyUuid, name: "External comms", roles: [], builtInKind: "external_comms" },
    })).uuid;
  }, 60_000);
  afterAll(async () => backend?.stop());

  it("shows a workspace admin all agents without the built-in ones, and others only their own", async () => {
    for (const read of [service.getAgentDashboardList, service.getAgentDashboard]) {
      const uuids = async (user: UserAuthContext) => (await read(user)).agents.map(agent => agent.uuid);
      expect(await uuids(admin)).toEqual([riker, unowned]);
      expect(await uuids(w.person)).toEqual([riker]);
      expect(await uuids(w.outsider)).toEqual([]);
    }
  });

  it("finds no summary for a built-in agent by its UUID", async () => {
    expect((await service.getAgentDashboard(admin, undefined, externalComms)).agents).toEqual([]);
    expect((await service.getAgentDashboard(admin, undefined, riker)).agents).toHaveLength(1);
  });

  it("answers not found on a built-in agent's page", async () => {
    const { default: AgentPage } = await import("@/app/(dashboard)/agents/[uuid]/page");
    const open = (uuid: string) => AgentPage({ params: Promise.resolve({ uuid }) });
    await expect(open(externalComms)).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect((await open(riker)).props.name).toBe("Riker");
  });
});
