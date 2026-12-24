import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import type { AuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return { getTranslations: async (namespace: string) => createTranslator({
    locale: "en", messages: (await import("../../../../messages/en.json")).default, namespace: namespace as never,
  }) };
});
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));

import {
  approveProposalAction, rejectProposalAction, submitProposalAction,
} from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import { POST as approveRoute } from "@/app/api/proposals/[uuid]/approve/route";
import { DELETE as unwaive, POST as waive } from "@/app/api/proposals/[uuid]/design-waiver/route";
import { GET as validateRoute } from "@/app/api/projects/[uuid]/proposals/[proposalUuid]/validate/route";
import { registerPmTools } from "@/mcp/tools/pm";
import { enablePresence } from "@/mcp/tools/presence";
import * as projectAccess from "@/services/project-access.service";
import { getProposal } from "@/services/proposal.service";
import { deleteIdea } from "../../idea.service";
import { designWaiverControls } from "../design-gate.service";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "./design-database-kit";
import { fakeProvider, resetWorld } from "./design-test-kit";

const DELETED = "E-DESIGN-IDEA-DELETED";

// A proposal's input idea can be deleted, or sit in a project the person cannot see. The first no longer blocks
// the checklist and submit; the second still does, also beside a deleted one.
describe("a proposal whose input idea was deleted or is hidden", () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let w: World;
  /** An editor of the proposal's project who is not a member of any other project. */
  let editor: UserAuthContext;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(() => stop?.());
  beforeEach(async () => {
    resetWorld();
    fakeProvider();
    w = await createWorld(db);
    editor = w.outsider;
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: editor.actorUuid, role: "editor" } });
  });

  // A fresh object per call, like a request: project access is cached per auth object.
  const as = <T extends AuthContext>(auth: T): T => (state.auth = { ...auth }) as T;
  const requireDesign = (on: boolean) => db.project.update({ where: { uuid: w.projectUuid }, data: { requireDesign: on } });
  const status = async (uuid: string) => (await db.proposal.findUniqueOrThrow({ where: { uuid } })).status;
  const deletedIdea = async () => {
    const idea = await w.newIdea({ title: "Deleted title", includesUi: false });
    return { idea, remove: () => deleteIdea(idea) };
  };
  const hiddenIdea = async (includesUi = false) => {
    const idea = await w.newIdea({ title: "Hidden title", includesUi });
    await db.idea.update({ where: { uuid: idea }, data: { projectUuid: await w.newProject("elsewhere") } });
    return idea;
  };
  const checklist = (proposal: string) => {
    as(editor);
    return callRoute(validateRoute, { uuid: w.projectUuid, proposalUuid: proposal }, undefined, "GET");
  };
  const submit = (proposal: string) => { as(editor); return submitProposalAction(proposal); };
  /** The MCP tools of an agent owned by the editor, behind the same access guard as the real server. */
  const editorsAgentTools = async () => {
    const agent = { ...await adminAgent(w), ownerUuid: editor.actorUuid };
    await db.agent.update({ where: { uuid: agent.actorUuid }, data: { ownerUuid: editor.actorUuid } });
    return mcpTools((server) => {
      enablePresence(server, agent);
      registerPmTools(server, agent);
    });
  };

  describe.each([["on", true], ["off", false]])("with the setting %s", (_name, on) => {
    beforeEach(() => requireDesign(on));

    it("shows the checklist and lets a person submit when the only problem is a deleted idea", async () => {
      const { idea, remove } = await deletedIdea();
      const proposal = await w.newProposal([idea, await w.newIdea({ includesUi: false })]);
      await remove();

      const { status: code, body } = await checklist(proposal);
      expect(code).toBe(200);
      const ids = body.data.issues.map((issue: { id: string }) => issue.id);
      expect(ids.includes(DELETED)).toBe(on);
      expect(body.data.valid).toBe(!on);
      expect(JSON.stringify(body)).not.toContain(idea);

      if (on) {
        // The design check refuses it, not the access check; a waiver is the way on.
        expect(await submit(proposal)).toEqual({ success: false, error: expect.stringMatching(/^An input idea was deleted, so nobody can tell/) });
        expect(await status(proposal)).toBe("draft");
        as(editor);
        expect((await callRoute(waive, { uuid: proposal }, { reason: "The idea was a duplicate" })).status).toBe(200);
      }
      expect(await submit(proposal)).toEqual({ success: true });
      expect(await status(proposal)).toBe("pending");
    });

    it("gives an agent the same through the MCP tools: a deleted idea does not block, a hidden one does", async () => {
      const { idea, remove } = await deletedIdea();
      const deletedOnly = await w.newProposal([idea, await w.newIdea({ includesUi: false })]);
      const hiddenOnly = await w.newProposal([await hiddenIdea()]);
      const both = await w.newProposal([idea, await hiddenIdea()]);
      await remove();
      const tools = await editorsAgentTools();
      const call = (tool: string, proposal: string) => tools.call(tool, { proposalUuid: proposal });

      for (const proposal of [hiddenOnly, both]) {
        for (const tool of ["chorus_pm_validate_proposal", "chorus_pm_submit_proposal"]) {
          expect(await call(tool, proposal), tool).toEqual({ isError: true, text: "Idea not found" });
        }
        expect(await status(proposal)).toBe("draft");
      }

      const validated = await call("chorus_pm_validate_proposal", deletedOnly);
      expect(validated.isError).toBe(false);
      expect(validated.text).not.toContain(idea);
      const { valid, issues } = JSON.parse(validated.text) as { valid: boolean; issues: { id: string }[] };
      expect(issues.some((issue) => issue.id === DELETED)).toBe(on);
      expect(valid).toBe(!on);

      const submitted = await call("chorus_pm_submit_proposal", deletedOnly);
      expect(submitted.text).not.toContain(idea);
      // With the setting on, the design check refuses it, not the access check.
      expect(submitted.isError).toBe(on);
      if (on) expect(submitted.text).toMatch(/input idea of this proposal was deleted/);
      expect(await status(deletedOnly)).toBe(on ? "draft" : "pending");
    });

    it("still refuses a hidden idea, alone or beside a deleted one", async () => {
      const hiddenOnly = await w.newProposal([await hiddenIdea()]);
      const { idea, remove } = await deletedIdea();
      const both = await w.newProposal([idea, await hiddenIdea()]);
      await remove();

      for (const proposal of [hiddenOnly, both]) {
        const { status: code, body } = await checklist(proposal);
        expect(code).toBe(404);
        expect(body.error.message).toBe("Idea not found");
        expect(JSON.stringify(body)).not.toContain("Hidden title");
        expect(await submit(proposal)).toEqual({ success: false, error: "Idea not found" });
        expect(await status(proposal)).toBe("draft");
      }
    });

    it("still refuses a deleted input document", async () => {
      const { uuid: document } = await db.document.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, type: "prd", title: "D", createdByUuid: w.person.actorUuid } });
      const proposal = await w.newProposal([document], { inputType: "document" });
      await db.document.delete({ where: { uuid: document } });

      expect(await checklist(proposal)).toMatchObject({ status: 404, body: { error: { message: "Document not found" } } });
      expect(await submit(proposal)).toEqual({ success: false, error: "Document not found" });
      expect(await status(proposal)).toBe("draft");
    });
  });

  describe("with the setting on", () => {
    beforeEach(() => requireDesign(true));

    it("gives a person the whole way out: refused, back to draft, waive, submit, approve", async () => {
      const { idea, remove } = await deletedIdea();
      const proposal = await w.newProposal([idea], { status: "pending" });
      await remove();
      const { [DELETED]: why } = (await import("../../../../messages/en.json")).default.proposalValidation;

      as(editor);
      expect(await approveProposalAction(proposal)).toEqual({ success: false, error: why, designCheckFailed: true });
      expect(why).not.toContain(idea);
      as(editor);
      const refusal = await callRoute(approveRoute, { uuid: proposal }, {});
      expect(refusal).toMatchObject({ status: 409, body: { error: { code: "DESIGN_CHECK_FAILED" } } });
      expect(JSON.stringify(refusal.body)).not.toContain(idea);
      expect(await status(proposal)).toBe("pending");

      as(editor);
      expect(await rejectProposalAction(proposal, "The design is missing")).toEqual({ success: true });
      expect(await status(proposal)).toBe("draft");
      expect((await checklist(proposal)).body.data.issues.map((issue: { id: string }) => issue.id)).toContain(DELETED);

      as(editor);
      expect((await callRoute(waive, { uuid: proposal }, { reason: "The idea was a duplicate" })).status).toBe(200);
      const waived = (await checklist(proposal)).body.data;
      expect(waived.valid).toBe(true);
      expect(waived.issues.map((issue: { id: string }) => issue.id)).toContain("I-DESIGN-WAIVED");

      expect(await submit(proposal)).toEqual({ success: true });
      as(editor);
      expect(await approveProposalAction(proposal)).toEqual({ success: true });
      expect(await status(proposal)).toBe("approved");
    });

    it("lets nobody waive a design for an idea they cannot see, alone or beside a deleted one", async () => {
      /** What the proposal page offers this person; the page has already checked they are a project editor. */
      const controls = async (auth: UserAuthContext, proposal: string) => designWaiverControls(
        as(auth), true, await db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid } }), (await getProposal(w.companyUuid, proposal))!,
      );
      const hiddenOnly = await w.newProposal([await hiddenIdea(true)]);
      const { idea, remove } = await deletedIdea();
      const both = await w.newProposal([idea, await hiddenIdea(true)]);
      const deletedOnly = await w.newProposal([idea]);
      // A hidden idea without UI needs no design, but the editor must get the same answer: it must not tell which.
      const hiddenPlain = await w.newProposal([await hiddenIdea(false)]);
      await remove();

      as(w.person);
      expect((await callRoute(waive, { uuid: hiddenPlain }, { reason: "Copy change" })).status).toBe(400);
      as(editor);
      expect(await callRoute(waive, { uuid: hiddenPlain }, { reason: "Copy change" }))
        .toEqual(await callRoute(waive, { uuid: hiddenOnly }, { reason: "Copy change" }));

      for (const proposal of [hiddenOnly, both]) {
        // The person who can see every idea gets the button; the editor who cannot gets neither button nor waiver.
        expect(await controls(w.person, proposal)).toEqual({ canWaive: true, canUndo: false });
        expect(await controls(editor, proposal)).toEqual({ canWaive: false, canUndo: false });
        as(editor);
        for (const body of [{ reason: "Copy change" }, {}]) {
          const refusal = await callRoute(waive, { uuid: proposal }, body);
          expect(refusal).toMatchObject({ status: 404, body: { error: { message: "Idea not found" } } });
          expect(JSON.stringify(refusal.body)).not.toContain("Hidden title");
        }
        expect((await db.proposal.findUniqueOrThrow({ where: { uuid: proposal } })).designWaivedAt).toBeNull();
        expect(await db.activity.count({ where: { targetUuid: proposal } })).toBe(0);

        // Once someone who can see the idea has waived, the editor may still undo it: Undo needs no more than approving.
        as(w.person);
        expect((await callRoute(waive, { uuid: proposal }, { reason: "Copy change" })).status).toBe(200);
        expect(await controls(editor, proposal)).toEqual({ canWaive: false, canUndo: true });
        as(editor);
        expect((await callRoute(unwaive, { uuid: proposal }, undefined, "DELETE")).status).toBe(200);
      }

      expect(await controls(editor, deletedOnly)).toEqual({ canWaive: true, canUndo: false });
      // Only a refused access hides the button. Any other failure reaches the page instead of hiding it.
      const project = await db.project.findUniqueOrThrow({ where: { uuid: w.projectUuid } });
      const proposal = (await getProposal(w.companyUuid, deletedOnly))!;
      const failure = vi.spyOn(projectAccess, "requireProposalInputsAccess").mockRejectedValueOnce(new Error("database is down"));
      await expect(designWaiverControls(as(editor), true, project, proposal)).rejects.toThrow("database is down");
      failure.mockRestore();
      as(editor);
      expect((await callRoute(waive, { uuid: deletedOnly }, { reason: "The idea was a duplicate" })).status).toBe(200);
    });

    it("tells an approver who cannot see another idea about the deleted one, without naming either", async () => {
      const { idea, remove } = await deletedIdea();
      const hidden = await hiddenIdea();
      await db.idea.update({ where: { uuid: hidden }, data: { includesUi: null } });
      const proposal = await w.newProposal([idea, hidden], { status: "pending" });
      await remove();
      const { [DELETED]: why } = (await import("../../../../messages/en.json")).default.proposalValidation;

      as(editor);
      expect(await approveProposalAction(proposal)).toEqual({ success: false, error: why, designCheckFailed: true });
      as(editor);
      const { body } = await callRoute(approveRoute, { uuid: proposal }, {});
      expect(body.error.details.issues.map((issue: { id: string }) => issue.id)).toEqual([DELETED]);
      for (const secret of ["Hidden title", "Deleted title", idea, hidden]) expect(JSON.stringify(body)).not.toContain(secret);
      expect(await status(proposal)).toBe("pending");
    });
  });
});
