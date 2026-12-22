import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

import { DELETE as unwaive, POST as waive } from "@/app/api/proposals/[uuid]/design-waiver/route";
import { PATCH as patchIdea } from "@/app/api/ideas/[uuid]/route";
import { POST as postIdea } from "@/app/api/projects/[uuid]/ideas/route";
import { GET as getProject, PATCH as patchProject } from "@/app/api/projects/[uuid]/route";
import { GET as validateRoute } from "@/app/api/projects/[uuid]/proposals/[proposalUuid]/validate/route";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { getProposal, rejectProposal, submitProposal, validateProposal } from "@/services/proposal.service";
import { linkDesign } from "../link.service";
import { listDesignerCandidates } from "../project-design.service";
import { refreshLink } from "../snapshot.service";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

const FRAME = "https://fake-design.example/frame/f1/edit";
const DESIGN_ISSUES = ["E-UI-MARK", "E-DESIGN-MISSING", "E-DESIGN-CAPTURE", "I-DESIGN-WAIVED"];

describe("design submit check, waiver, project setting and UI mark", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    fakeProvider();
    w = await createWorld(db);
    await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: true } });
  });

  // A fresh object per call, like a request: project access is cached per auth object.
  const as = <T extends AuthContext>(auth: T): T => (state.auth = { ...auth }) as T;
  const designIssues = async (proposalUuid: string) =>
    (await validateProposal(w.companyUuid, proposalUuid)).issues.filter((issue) => DESIGN_ISSUES.includes(issue.id)).map(({ id, level, field }) => ({ id, level, field }));
  const submit = (proposalUuid: string) => submitProposal(proposalUuid, w.companyUuid, { actorType: "user", actorUuid: w.person.actorUuid });
  const status = async (uuid: string) => (await db.proposal.findUniqueOrThrow({ where: { uuid } })).status;
  const link = async (proposalUuid: string, urlOrId: string) => {
    const linked = await linkDesign(w.person, { proposalUuid, providerId: "fake", urlOrId });
    if (!linked.ok) throw new Error("link failed");
    return linked.link.uuid;
  };
  const refused = async (proposalUuid: string, ...ids: string[]) => {
    expect((await designIssues(proposalUuid)).map((issue) => issue.id)).toEqual(ids);
    await expect(submit(proposalUuid)).rejects.toThrow();
    expect(await status(proposalUuid)).toBe("draft");
  };
  const accepted = async (proposalUuid: string) => {
    await submit(proposalUuid);
    expect(await status(proposalUuid)).toBe("pending");
  };

  describe("submit check", () => {
    it("refuses an unmarked idea and names it", async () => {
      const proposal = await w.newProposal([await w.newIdea({ title: "Unmarked" }), await w.newIdea({ includesUi: false })]);
      expect(await designIssues(proposal)).toEqual([{ id: "E-UI-MARK", level: "error", field: "Unmarked" }]);
      await refused(proposal, "E-UI-MARK");
    });

    it("refuses a UI idea with no link or only a file link, and a frame without an image", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await refused(proposal, "E-DESIGN-MISSING");

      await refreshLink(w.person, await link(proposal, "abc"));
      expect(await db.designSnapshot.count({ where: { link: { proposalUuid: proposal }, imageMime: { not: null } } })).toBe(1);
      await refused(proposal, "E-DESIGN-MISSING");

      const frame = await link(proposal, FRAME);
      await refused(proposal, "E-DESIGN-CAPTURE");
      fakeProvider().setFailureMode("auth");
      expect(await refreshLink(w.person, frame)).toMatchObject({ ok: false });
      await refused(proposal, "E-DESIGN-CAPTURE");
    });

    it("names every frame that has no image, and only those", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true }), await w.newIdea({ includesUi: false })]);
      await refreshLink(w.person, await link(proposal, FRAME));
      await link(proposal, "https://fake-design.example/frame/f2/edit");
      const { title } = await db.designLink.findFirstOrThrow({ where: { proposalUuid: proposal, externalId: "f2" } });
      expect(await designIssues(proposal)).toEqual([{ id: "E-DESIGN-CAPTURE", level: "error", field: title }]);
    });

    it("accepts a non-UI idea and captured frames, also after a later pin failed", async () => {
      await accepted(await w.newProposal([await w.newIdea({ includesUi: false })]));

      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      await refreshLink(w.person, await link(proposal, FRAME));
      fakeProvider().setFailureMode("auth");
      await accepted(proposal);
      await vi.waitFor(async () => expect(await db.designSnapshot.count({
        where: { link: { proposalUuid: proposal }, trigger: "proposal_submit", error: { not: null } },
      })).toBe(1), { timeout: 10_000 });
      await rejectProposal(proposal, w.person.actorUuid, "again");
      await accepted(proposal);
    });

    it("accepts a waiver, which does not replace the UI mark", async () => {
      const idea = await w.newIdea();
      const proposal = await w.newProposal([idea]);
      as(w.person);
      expect((await callRoute(waive, { uuid: proposal }, { reason: "Copy change" })).status).toBe(200);
      await refused(proposal, "E-UI-MARK", "I-DESIGN-WAIVED");
      await db.idea.update({ where: { uuid: idea }, data: { includesUi: true } });
      expect(await designIssues(proposal)).toEqual([{ id: "I-DESIGN-WAIVED", level: "info", field: undefined }]);
      await accepted(proposal);
    });

    it("changes nothing when the setting is off, or for a proposal made from a document", async () => {
      const ideas = [await w.newIdea(), await w.newIdea({ includesUi: true })];
      const fromIdeas = await w.newProposal(ideas);
      const { uuid: document } = await db.document.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, type: "prd", title: "D", createdByUuid: w.person.actorUuid } });
      const fromDocument = await w.newProposal([document], { inputType: "document" });

      const on = await validateProposal(w.companyUuid, fromDocument);
      expect((await designIssues(fromIdeas)).map((issue) => issue.id)).toEqual(["E-UI-MARK", "E-DESIGN-MISSING"]);
      const withoutDesign = (await validateProposal(w.companyUuid, fromIdeas)).issues.filter((issue) => !DESIGN_ISSUES.includes(issue.id));
      await db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: false } });

      expect(await validateProposal(w.companyUuid, fromDocument)).toEqual(on);
      expect(await validateProposal(w.companyUuid, fromIdeas)).toEqual({ valid: true, issues: withoutDesign });
      await accepted(fromIdeas);
    });

    it("never calls the provider, and MCP and REST return the same result", async () => {
      const proposal = await w.newProposal([await w.newIdea({ title: "Unmarked" }), await w.newIdea({ includesUi: true })]);
      await link(proposal, FRAME);
      const provider = fakeProvider() as unknown as Record<string, unknown>;
      const spies = Object.keys(provider).filter((key) => typeof provider[key] === "function").map((key) => vi.spyOn(provider as never, key as never));
      expect(spies.length).toBeGreaterThan(3);
      const network = vi.spyOn(globalThis, "fetch");

      const agent = await w.newAgent("PM", ["pm_agent"]);
      const viaMcp = await mcpTools((server) => registerPmTools(server, agent)).call("chorus_pm_validate_proposal", { proposalUuid: proposal });
      as(w.person);
      const viaRest = await callRoute(validateRoute, { uuid: w.projectUuid, proposalUuid: proposal }, undefined, "GET");

      expect(JSON.parse(viaMcp.text)).toEqual(viaRest.body.data);
      expect(viaRest.body.data).toMatchObject({ valid: false });
      expect(viaRest.body.data.issues.map((issue: { id: string }) => issue.id)).toEqual(expect.arrayContaining(["E-UI-MARK", "E-DESIGN-CAPTURE"]));
      for (const spy of [...spies, network]) expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("waiver", () => {
    it("needs a reason, is recorded as activity, shows on the proposal and can be undone", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      as(w.person);
      for (const body of [{}, { reason: "  " }, { reason: 5 }, null]) {
        expect((await callRoute(waive, { uuid: proposal }, body)).status).toBe(422);
      }
      expect((await callRoute(unwaive, { uuid: proposal }, undefined, "DELETE")).status).toBe(400);
      expect(await db.activity.count({ where: { targetUuid: proposal } })).toBe(0);

      const waived = await callRoute(waive, { uuid: proposal }, { reason: " Copy change " });
      expect(waived.body.data.designWaiver).toMatchObject({ waivedBy: { type: "user", uuid: w.person.actorUuid }, reason: "Copy change", waivedAt: expect.any(String) });
      expect((await getProposal(w.companyUuid, proposal))?.designWaiver).toEqual(waived.body.data.designWaiver);

      const undone = await callRoute(unwaive, { uuid: proposal }, undefined, "DELETE");
      expect(undone).toMatchObject({ status: 200, body: { data: { designWaiver: null } } });
      await refused(proposal, "E-DESIGN-MISSING");
      const activities = await db.activity.findMany({ where: { targetUuid: proposal }, orderBy: { id: "asc" }, select: { action: true, actorType: true, actorUuid: true, value: true } });
      const by = { actorType: "user", actorUuid: w.person.actorUuid };
      expect(activities).toEqual([
        { action: "design_waived", ...by, value: { reason: "Copy change" } },
        { action: "design_waiver_removed", ...by, value: null },
      ]);
    });

    it("refuses agents with every permission, people without access, and proposals that are not drafts", async () => {
      const proposal = await w.newProposal([await w.newIdea({ includesUi: true })]);
      const attempt = async (auth: AuthContext) => {
        as(auth);
        return [
          (await callRoute(waive, { uuid: proposal }, { reason: "r" })).status,
          (await callRoute(unwaive, { uuid: proposal }, undefined, "DELETE")).status,
        ];
      };
      const viewer = { ...w.outsider };
      expect(await attempt(await adminAgent(w))).toEqual([403, 403]);
      expect(await attempt(w.outsider)).toEqual([404, 404]);
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: viewer.actorUuid, role: "viewer" } });
      expect(await attempt(viewer)).toEqual([403, 403]);
      await db.proposal.update({ where: { uuid: proposal }, data: { status: "pending" } });
      expect(await attempt(w.person)).toEqual([400, 400]);
      expect((await db.proposal.findUniqueOrThrow({ where: { uuid: proposal } })).designWaivedAt).toBeNull();
      expect(await db.activity.count({ where: { targetUuid: proposal } })).toBe(0);
    });
  });

  describe("project setting", () => {
    const patch = (auth: AuthContext, body: Record<string, unknown>) => {
      as(auth);
      return callRoute(patchProject, { uuid: w.projectUuid }, body, "PATCH");
    };
    const stored = () => db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid }, select: { requireDesign: true, designerAgentUuid: true } });

    it("lets a project admin set both fields, and REST and chorus_get_project show them", async () => {
      const designer = await w.newAgent("Designer", ["designer_agent"]);
      const saved = await patch(w.person, { requireDesign: false, designerAgentUuid: designer.actorUuid });
      const expected = { requireDesign: false, designerAgent: { uuid: designer.actorUuid, name: "Designer" } };
      expect(saved).toMatchObject({ status: 200, body: { data: expected } });
      as(w.person);
      expect((await callRoute(getProject, { uuid: w.projectUuid }, undefined, "GET")).body.data).toMatchObject(expected);
      const viaMcp = await mcpTools((server) => registerPublicTools(server, designer)).call("chorus_get_project", { projectUuid: w.projectUuid });
      expect(JSON.parse(viaMcp.text)).toMatchObject(expected);

      await db.agent.delete({ where: { uuid: designer.actorUuid } });
      expect((await patch(w.person, { name: "Renamed" })).body.data).toMatchObject({ name: "Renamed", designerAgent: null });
      expect((await patch(w.person, { designerAgentUuid: null })).status).toBe(200);
      expect(await stored()).toEqual({ requireDesign: false, designerAgentUuid: null });
    });

    it("refuses agents with every permission and people who cannot manage the project", async () => {
      const agent = await adminAgent(w);
      for (const body of [{ requireDesign: false }, { designerAgentUuid: agent.actorUuid }, { designerAgentUuid: null }]) {
        expect((await patch(agent, body)).status).toBe(403);
        expect((await patch(w.outsider, body)).status).toBe(404);
      }
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "editor" } });
      expect((await patch(w.outsider, { requireDesign: false })).status).toBe(403);
      expect(await stored()).toEqual({ requireDesign: true, designerAgentUuid: null });
      expect((await patch(agent, { name: "By agent" })).status).toBe(200);
    });

    it("accepts only agents with design, task and document write as the designer", async () => {
      const grants = ["design:write", "task:write", "document:write"];
      const able = [await w.newAgent("A custom", [], grants), await w.newAgent("B preset", ["designer_agent"])];
      const unable = [
        ...await Promise.all(grants.map((missing) => w.newAgent(`no ${missing}`, [], grants.filter((grant) => grant !== missing)))),
        await w.newAgent("Developer", ["developer_agent"]),
        await w.newAgent("PM", ["pm_agent"]),
      ];
      const other = await createWorld(db);
      const foreign = await other.newAgent("Foreign", ["designer_agent"]);

      expect((await listDesignerCandidates(w.companyUuid)).map((agent) => agent.uuid)).toEqual(able.map((agent) => agent.actorUuid));
      for (const { actorUuid } of able) expect((await patch(w.person, { designerAgentUuid: actorUuid })).status).toBe(200);
      for (const { actorUuid } of [...unable, foreign]) expect((await patch(w.person, { designerAgentUuid: actorUuid })).status).toBe(422);
      expect((await stored()).designerAgentUuid).toBe(able[1].actorUuid);
    });

    it("can only be turned on while a design plugin is enabled", async () => {
      await patch(w.person, { requireDesign: false });
      await db.designPluginConfig.updateMany({ where: { companyUuid: w.companyUuid }, data: { enabled: false } });
      expect((await patch(w.person, { requireDesign: true })).status).toBe(422);
      expect((await patch(w.person, { requireDesign: "yes" })).status).toBe(422);
      expect((await patch(w.person, { requireDesign: false })).status).toBe(200);
      expect((await stored()).requireDesign).toBe(false);
    });

    it("still saves after the plugin is disabled while the setting is on, and can then be turned off", async () => {
      await db.designPluginConfig.updateMany({ where: { companyUuid: w.companyUuid }, data: { enabled: false } });
      const designer = await w.newAgent("Designer", ["designer_agent"]);
      for (const body of [{ name: "Renamed" }, { requireDesign: true }, { requireDesign: true, designerAgentUuid: designer.actorUuid }]) {
        expect((await patch(w.person, body)).status).toBe(200);
        expect((await stored()).requireDesign).toBe(true);
      }
      expect((await patch(w.person, { requireDesign: false })).status).toBe(200);
      expect(await stored()).toEqual({ requireDesign: false, designerAgentUuid: designer.actorUuid });
      expect((await patch(w.person, { requireDesign: true })).status).toBe(422);
    });
  });

  describe("UI mark", () => {
    const mark = async (uuid: string) => {
      const { includesUi, includesUiSetByType } = await db.idea.findUniqueOrThrow({ where: { uuid } });
      return [includesUi, includesUiSetByType];
    };
    const patch = async (auth: AuthContext, uuid: string, includesUi: unknown) => {
      as(auth);
      return (await callRoute(patchIdea, { uuid }, { includesUi }, "PATCH")).status;
    };

    it("records who set it, over REST and MCP", async () => {
      const agent = await adminAgent(w);
      const tools = mcpTools((server) => registerPmTools(server, agent));
      const create = async (auth: AuthContext) => {
        as(auth);
        return (await callRoute(postIdea, { uuid: w.projectUuid }, { title: "New", includesUi: true })).body.data;
      };
      expect(await create(w.person)).toMatchObject({ includesUi: true, includesUiSetByType: "user" });
      expect(await create(agent)).toMatchObject({ includesUi: true, includesUiSetByType: "agent" });
      const viaMcp = await tools.call("chorus_pm_create_idea", { projectUuid: w.projectUuid, title: "New", includesUi: false });
      const { uuid } = await db.idea.findFirstOrThrow({ where: { projectUuid: w.projectUuid }, orderBy: { id: "desc" } });
      expect(viaMcp.isError).toBe(false);
      expect(await mark(uuid)).toEqual([false, "agent"]);
      expect((await tools.call("chorus_edit_idea", { ideaUuid: uuid, includesUi: true })).isError).toBe(false);
      expect(await mark(uuid)).toEqual([true, "agent"]);
    });

    it("keeps a person's choice against agents with every permission, until a person clears it", async () => {
      const agent = await adminAgent(w);
      const tools = mcpTools((server) => registerPmTools(server, agent));
      const idea = await w.newIdea({ includesUi: true, includesUiSetByType: "agent" });
      const parent = await w.newIdea();
      expect(await patch(w.person, idea, true)).toBe(200);
      expect(await mark(idea)).toEqual([true, "user"]);

      for (const value of [false, null]) {
        expect(await patch(agent, idea, value)).toBe(409);
        expect(await tools.call("chorus_edit_idea", { ideaUuid: idea, includesUi: value, parentUuid: parent, title: "Changed" })).toMatchObject({ isError: true, text: expect.stringContaining("person") });
      }
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: idea } })).toMatchObject({ title: "Idea", parentUuid: null });
      expect(await patch(agent, idea, true)).toBe(200);
      expect(await mark(idea)).toEqual([true, "user"]);
      expect(await patch(w.outsider, idea, false)).toBe(404);
      expect(await patch(w.person, idea, "yes")).toBe(422);

      expect(await patch(w.person, idea, null)).toBe(200);
      expect(await mark(idea)).toEqual([null, null]);
      expect(await patch(agent, idea, false)).toBe(200);
      expect(await mark(idea)).toEqual([false, "agent"]);
    });

    it("refuses an agent whose write races a person's", async () => {
      const agent = await adminAgent(w);
      const { updateIdea } = await import("../../idea.service");
      const idea = await w.newIdea({ includesUi: false, includesUiSetByType: "agent" });
      const read = db.idea.findFirst.bind(db.idea);
      // The person's change lands between the agent's read and its write.
      vi.spyOn(db.idea, "findFirst").mockImplementationOnce((async (args: never) => {
        const row = await read(args);
        await db.idea.update({ where: { uuid: idea }, data: { includesUi: false, includesUiSetByType: "user" } });
        return row;
      }) as never);
      await expect(updateIdea(idea, w.companyUuid, { includesUi: true }, { actorType: "agent", actorUuid: agent.actorUuid })).rejects.toMatchObject({ status: 409 });
      expect(await mark(idea)).toEqual([false, "user"]);
    });
  });
});

