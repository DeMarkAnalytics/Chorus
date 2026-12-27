// Which agents the Agents dashboard shows, on a real database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

describe("agents on the dashboard", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>> | undefined;
  let service: typeof import("../agent-dashboard.service");
  let w: World;
  let riker: string;
  let externalComms: string;

  beforeAll(async () => {
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    service = await import("../agent-dashboard.service");
    w = await createWorld(db);
    riker = (await w.newAgent("Riker", ["developer_agent"])).actorUuid;
    externalComms = (await db.agent.create({
      data: { companyUuid: w.companyUuid, name: "External comms", roles: [], builtInKind: "external_comms" },
    })).uuid;
  }, 60_000);
  afterAll(async () => backend?.stop());

  it("lists the company's agents without the built-in ones", async () => {
    const { agents } = await service.getAgentDashboardList(w.person);
    expect(agents.map(agent => agent.uuid)).toEqual([riker]);
  });

  it("leaves built-in agents out of the full dashboard with tokens and plan limits", async () => {
    const { agents } = await service.getAgentDashboard(w.person);
    expect(agents.map(agent => agent.uuid)).toEqual([riker]);
  });

  it("finds no summary for a built-in agent by its UUID", async () => {
    expect((await service.getAgentDashboard(w.person, undefined, externalComms)).agents).toEqual([]);
    expect((await service.getAgentDashboard(w.person, undefined, riker)).agents).toHaveLength(1);
  });
});
