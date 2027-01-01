import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

import { updateProjectAction } from "@/app/(dashboard)/projects/[uuid]/actions";
import { getIdeaAction } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/actions";
import { updateIdeaAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import { GET as designSettings } from "@/app/api/projects/[uuid]/design-settings/route";
import { assertAssigneeProjectAccess } from "@/services/task.service";
import { callRoute, createWorld, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

// What the project settings form and the idea page use: the settings route and the three server actions.
describe("the design setting and the UI mark, as the pages read and save them", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;
  let designer: string;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    fakeProvider();
    w = await createWorld(db);
    designer = (await w.newAgent("Designer", ["designer_agent"])).actorUuid;
    await w.newAgent("Developer", ["developer_agent"]);
  });

  // A fresh object per call, like a request: project access is cached per auth object.
  const as = <T extends AuthContext | null>(auth: T): T => (state.auth = auth && { ...auth }) as T;
  const member = async (role: string): Promise<UserAuthContext> => {
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role } });
    return w.outsider;
  };
  const stored = () => db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid }, select: { name: true, requireDesign: true, designerAgentUuid: true } });
  const disablePlugin = () => db.designPluginConfig.updateMany({ where: { companyUuid: w.companyUuid }, data: { enabled: false } });
  const read = (projectUuid = w.projectUuid) => callRoute(designSettings, { uuid: projectUuid }, undefined, "GET");
  const save = (data: { requireDesign?: boolean; designerAgentUuid?: string | null; name?: string }) =>
    updateProjectAction(w.projectUuid, { ...data, agentCwds: { upserts: [], clears: [] } });

  describe("GET /api/projects/[uuid]/design-settings", () => {
    it("gives the setting, the agents that can be the designer, and whether a plugin is enabled", async () => {
      as(w.person);
      expect(await read()).toEqual({ status: 200, body: { success: true, data: {
        requireDesign: false, designerAgent: null, designerCandidates: [{ uuid: designer, name: "Designer" }], designPluginEnabled: true,
      } } });

      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true, designerAgentUuid: designer } });
      await disablePlugin();
      as(w.person);
      expect((await read()).body.data).toEqual({
        requireDesign: true, designerAgent: { uuid: designer, name: "Designer" }, designerCandidates: [{ uuid: designer, name: "Designer" }], designPluginEnabled: false,
      });
    });

    it("can be read by a viewer of the project, and by an agent with project:read, which gets no list of agents", async () => {
      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true, designerAgentUuid: designer } });
      const candidates = [{ uuid: designer, name: "Designer" }];
      as(await member("viewer"));
      expect(await read()).toMatchObject({ status: 200, body: { data: { designerCandidates: candidates } } });
      as(await w.newAgent("Reader", ["developer_agent"]));
      expect(await read()).toEqual({ status: 200, body: { success: true, data: {
        requireDesign: true, designerAgent: candidates[0], designerCandidates: [], designPluginEnabled: true,
      } } });
    });

    it("refuses a visitor, a person outside the project, an agent without project:read, and an unknown project", async () => {
      as(null);
      expect((await read()).status).toBe(401);
      as(w.outsider);
      expect((await read()).status).toBe(404);
      as({ ...(await w.newAgent("Bare", [], [])), permissions: [] });
      expect((await read()).status).toBe(403);
      as(w.person);
      expect((await read("00000000-0000-4000-8000-000000000000")).status).toBe(404);
    });
  });

  describe("saving the project settings form", () => {
    it("turns the setting on with a designer, together with the other fields", async () => {
      as(w.person);
      expect((await save({ name: "Renamed", requireDesign: true, designerAgentUuid: designer })).success).toBe(true);
      expect(await stored()).toEqual({ name: "Renamed", requireDesign: true, designerAgentUuid: designer });
    });

    it("leaves both design fields alone when the form sends neither", async () => {
      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true, designerAgentUuid: designer } });
      await disablePlugin();
      as(w.person);
      expect((await save({ name: "Renamed" })).success).toBe(true);
      expect(await stored()).toEqual({ name: "Renamed", requireDesign: true, designerAgentUuid: designer });
    });

    it("clears the designer and turns the setting off", async () => {
      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true, designerAgentUuid: designer } });
      as(w.person);
      expect((await save({ designerAgentUuid: null })).success).toBe(true);
      expect(await stored()).toMatchObject({ requireDesign: true, designerAgentUuid: null });
      as(w.person);
      expect((await save({ requireDesign: false })).success).toBe(true);
      expect(await stored()).toMatchObject({ requireDesign: false, designerAgentUuid: null });
    });

    it("refuses to turn the setting on without an enabled design plugin, and saves nothing", async () => {
      await disablePlugin();
      as(w.person);
      const result = await save({ name: "Renamed", requireDesign: true });
      expect(result).toEqual({ success: false, error: { code: "design_plugin_disabled", message: expect.any(String) } });
      expect(await stored()).toEqual({ name: "project", requireDesign: false, designerAgentUuid: null });
    });

    it("refuses an agent that cannot be the designer, and saves nothing", async () => {
      const developer = (await db.agent.findFirstOrThrow({ where: { companyUuid: w.companyUuid, name: "Developer" } })).uuid;
      as(w.person);
      const result = await save({ name: "Renamed", requireDesign: true, designerAgentUuid: developer });
      expect(result).toEqual({ success: false, error: { code: "designer_not_eligible", message: expect.any(String) } });
      expect(await stored()).toEqual({ name: "project", requireDesign: false, designerAgentUuid: null });
    });

    describe("in a private project", () => {
      const agentOf = async (name: string, ownerUuid: string | null) => (await db.agent.create({ data: {
        companyUuid: w.companyUuid, ownerUuid, name, roles: [], permissions: ["design:write", "task:write", "document:write"],
      } })).uuid;
      const offered = async () => (as(w.person), (await read()).body.data.designerCandidates.map((agent: { name: string }) => agent.name));
      const choose = (designerAgentUuid: string) => (as(w.person), save({ designerAgentUuid }));
      /** Assigning a task to the agent, the rule that the list has to match. */
      const canBeGivenATask = (uuid: string) =>
        assertAssigneeProjectAccess(w.companyUuid, { type: "agent", uuid }, w.projectUuid).then(() => true, () => false);

      it("offers and accepts only agents that could be given a task there", async () => {
        const without = await agentOf("Without access", w.outsider.actorUuid);
        expect(await offered()).toEqual(["Designer"]);
        expect(await canBeGivenATask(without)).toBe(false);
        expect(await choose(without)).toMatchObject({ success: false, error: { code: "designer_not_eligible" } });
        expect((await stored()).designerAgentUuid).toBeNull();

        await member("viewer");
        expect(await offered()).toEqual(["Designer"]);
        expect(await canBeGivenATask(without)).toBe(false);
        expect((await choose(without)).success).toBe(false);

        await db.projectMember.updateMany({ where: { projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid }, data: { role: "editor" } });
        expect(await offered()).toEqual(["Designer", "Without access"]);
        expect(await canBeGivenATask(without)).toBe(true);
        expect((await choose(without)).success).toBe(true);
        expect((await stored()).designerAgentUuid).toBe(without);
      });

      it("still saves other settings with an unchanged designer that lost its access", async () => {
        await member("editor");
        const agent = await agentOf("Lost access", w.outsider.actorUuid);
        expect((await choose(agent)).success).toBe(true);
        await db.projectMember.deleteMany({ where: { projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid } });
        expect(await offered()).toEqual(["Designer"]);
        as(w.person);
        expect((await save({ name: "Renamed", requireDesign: true, designerAgentUuid: agent })).success).toBe(true);
        expect(await stored()).toEqual({ name: "Renamed", requireDesign: true, designerAgentUuid: agent });

        expect((await choose(designer)).success).toBe(true);
        expect((await choose(agent)).success).toBe(false);
      });

      it("offers everyone's agents once the project is public", async () => {
        await agentOf("Without access", w.outsider.actorUuid);
        await db.project.update({ where: { uuid: w.projectUuid }, data: { visibility: "public" } });
        expect(await offered()).toEqual(["Designer", "Without access"]);
      });
    });

    it("refuses a badly typed value without naming a design reason", async () => {
      as(w.person);
      const result = await save({ requireDesign: "yes" as never });
      expect(result).toEqual({ success: false, error: { code: "INTERNAL_ERROR", message: "Failed to update project" } });
      expect(await stored()).toMatchObject({ requireDesign: false });
    });

    it("refuses a person who cannot manage the project", async () => {
      as(await member("editor"));
      const result = await save({ requireDesign: true, designerAgentUuid: designer });
      expect(result).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
      expect(await stored()).toMatchObject({ requireDesign: false, designerAgentUuid: null });
    });
  });

  describe("the idea page", () => {
    it("is told whether the idea's project requires a design", async () => {
      const idea = await w.newIdea();
      as(w.person);
      expect(await getIdeaAction(idea)).toMatchObject({ success: true, requireDesign: false, data: { uuid: idea, includesUi: null, includesUiSetByType: null } });
      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true } });
      as(w.person);
      expect(await getIdeaAction(idea)).toMatchObject({ success: true, requireDesign: true });
      as(w.outsider);
      expect(await getIdeaAction(idea)).toMatchObject({ success: false });
    });

    it("saves Yes, No and Not set for a person, and records that a person set it", async () => {
      const idea = await w.newIdea({ title: "Export wizard", includesUi: true, includesUiSetByType: "agent" });
      const mark = () => db.idea.findUniqueOrThrow({ where: { uuid: idea }, select: { title: true, includesUi: true, includesUiSetByType: true } });
      // The panel sends the mark alone: no title or content, so nothing is logged as an edit.
      const set = (includesUi: boolean | null) => updateIdeaAction({ ideaUuid: idea, projectUuid: w.projectUuid, includesUi });

      as(w.person);
      expect((await set(false)).success).toBe(true);
      expect(await mark()).toEqual({ title: "Export wizard", includesUi: false, includesUiSetByType: "user" });
      as(w.person);
      expect((await set(true)).success).toBe(true);
      expect(await mark()).toMatchObject({ includesUi: true, includesUiSetByType: "user" });
      as(w.person);
      expect((await set(null)).success).toBe(true);
      expect(await mark()).toEqual({ title: "Export wizard", includesUi: null, includesUiSetByType: null });
      expect(await db.activity.count({ where: { targetUuid: idea, action: "edited" } })).toBe(0);
    });

    it("leaves the mark alone when an edit does not send it, and refuses a value that is not Yes, No or Not set", async () => {
      const idea = await w.newIdea({ includesUi: true, includesUiSetByType: "agent" });
      const mark = () => db.idea.findUniqueOrThrow({ where: { uuid: idea }, select: { title: true, includesUi: true, includesUiSetByType: true } });
      as(w.person);
      expect((await updateIdeaAction({ ideaUuid: idea, projectUuid: w.projectUuid, title: "Renamed", content: null })).success).toBe(true);
      expect(await mark()).toEqual({ title: "Renamed", includesUi: true, includesUiSetByType: "agent" });
      as(w.person);
      expect(await updateIdeaAction({ ideaUuid: idea, projectUuid: w.projectUuid, title: "Again", content: null, includesUi: "yes" as never }))
        .toEqual({ success: false, error: "Invalid arguments" });
      expect(await mark()).toEqual({ title: "Renamed", includesUi: true, includesUiSetByType: "agent" });
    });

    it("refuses a person who can only view the project", async () => {
      const idea = await w.newIdea();
      as(await member("viewer"));
      expect(await updateIdeaAction({ ideaUuid: idea, projectUuid: w.projectUuid, title: "Idea", content: null, includesUi: true })).toMatchObject({ success: false });
      expect((await db.idea.findUniqueOrThrow({ where: { uuid: idea } })).includesUi).toBeNull();
    });
  });
});
