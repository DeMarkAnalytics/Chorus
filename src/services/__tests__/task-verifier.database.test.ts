// Who verified a finished task, and for whom an agent did it. Runs on a real database engine.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn() } }));

import { verifyTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { getTaskActivitiesAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/activity-actions";
import { PATCH as patchTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { updateTask } from "../task.service";

describe("the verifier of a task", () => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let world: World;
  let admin: AgentAuthContext;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(async () => { await stop?.(); });
  beforeEach(async () => {
    world = await createWorld(db);
    admin = await adminAgent(world);
  });

  const submitted = async () => (await db.task.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Build the feature", createdByUuid: world.person.actorUuid,
    status: "to_verify", assigneeType: "agent", assigneeUuid: admin.actorUuid,
  } })).uuid;
  const verifier = async (uuid: string) => {
    state.auth = world.person;
    return (await getTaskActivitiesAction(uuid)).verifier;
  };
  const byPerson = async (uuid: string) => {
    state.auth = world.person;
    expect(await verifyTaskAction(uuid)).toEqual({ success: true });
  };
  const byTool = async (uuid: string) => {
    expect((await mcpTools((server) => registerAdminTools(server, admin)).call("chorus_admin_verify_task", { taskUuid: uuid })).isError).toBe(false);
  };
  const byRest = async (uuid: string) => {
    state.auth = admin;
    expect((await callRoute(patchTaskRoute, { uuid }, { status: "done" }, "PATCH")).status).toBe(200);
  };

  it("is the person, without an owner", async () => {
    const uuid = await submitted();
    expect(await verifier(uuid)).toBeNull();
    await byPerson(uuid);
    expect(await verifier(uuid)).toEqual({ name: "person", ownerName: null });
  });

  it.each([["the MCP tool", byTool], ["REST", byRest]] as const)("is the agent through %s, for the owner it had then", async (_name, verify) => {
    const uuid = await submitted();
    await verify(uuid);
    expect(await db.activity.findMany({ where: { targetUuid: uuid, action: "verified" }, select: { actorUuid: true, value: true } }))
      .toEqual([{ actorUuid: admin.actorUuid, value: { onBehalfOf: { uuid: world.person.actorUuid, name: "person" } } }]);
    await db.agent.update({ where: { uuid: admin.actorUuid }, data: { ownerUuid: world.outsider.actorUuid } });
    expect(await verifier(uuid)).toEqual({ name: "Admin", ownerName: "person" });
  });

  it("is the plain agent for a verification from before the owner was saved", async () => {
    const uuid = await submitted();
    await updateTask(uuid, { status: "done" }, { actorType: "agent", actorUuid: admin.actorUuid }, "to_verify");
    expect(await verifier(uuid)).toEqual({ name: "Admin", ownerName: null });
    await db.activity.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, targetType: "task", targetUuid: uuid,
      actorType: "agent", actorUuid: admin.actorUuid, action: "verified",
    } });
    expect(await verifier(uuid)).toEqual({ name: "Admin", ownerName: null });
  });

  it("is the last one to verify, and nobody while the task is open again", async () => {
    const uuid = await submitted();
    await byTool(uuid);
    await updateTask(uuid, { status: "in_progress" }, { actorType: "user", actorUuid: world.person.actorUuid }, "done");
    expect(await verifier(uuid)).toBeNull();
    await updateTask(uuid, { status: "to_verify" }, { actorType: "agent", actorUuid: admin.actorUuid }, "in_progress");
    await byPerson(uuid);
    expect(await verifier(uuid)).toEqual({ name: "person", ownerName: null });
  });

  it("is left out when the verifying agent was deleted", async () => {
    const uuid = await submitted();
    await byTool(uuid);
    await db.agent.delete({ where: { uuid: admin.actorUuid } });
    expect(await verifier(uuid)).toBeNull();
  });
});
