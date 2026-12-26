// The repository list of a proposal, from the draft to approval and back, on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { createTranslator } from "next-intl";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import en from "../../../../messages/en.json";
import { createWorld, mcpTools, startDatabase, startPostgresDatabase, type World } from "../../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as object | null }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth && { ...state.auth } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "proposals.repositories") => createTranslator({ locale: "en", messages: en, namespace }) }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "proposal_repositories", "proposal-repositories") }] : []),
];

const github = (repo: string) => ({ hostId: "github", repo, url: `https://github.com/${repo}` });
const MISSING = "00000000-0000-4000-8000-000000000000";
const TWENTY = Array.from({ length: 20 }, (_, index) => `acme/r${index}`);

describe.each(backends)("proposal repositories on $name", { timeout: 30_000 }, ({ start }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let draft: string;
  let proposals: typeof import("../../proposal.service");
  let records: typeof import("../record.service");
  let actions: typeof import("@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions");
  let registerPmTools: typeof import("@/mcp/tools/pm").registerPmTools;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
    proposals = await import("../../proposal.service");
    records = await import("../record.service");
    actions = await import("@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions");
    ({ registerPmTools } = await import("@/mcp/tools/pm"));
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  beforeEach(async () => {
    w = await createWorld(db);
    ideaUuid = await w.newIdea();
    draft = await w.newProposal([ideaUuid], { status: "draft" });
    state.auth = w.person;
    vi.clearAllMocks();
  });

  const tools = async (roles = ["pm_agent"]) => {
    const agent = await w.newAgent("Planner", roles);
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: agent.actorUuid } });
    return mcpTools((server) => registerPmTools(server, agent));
  };
  const set = (repositories: string[], proposalUuid = draft) => proposals.setProposalRepositories(proposalUuid, w.companyUuid, repositories);
  const stored = async (proposalUuid = draft) => (await proposals.getProposal(w.companyUuid, proposalUuid))!.repositories.map(({ repo }) => repo);
  const ofIdea = async (uuid = ideaUuid) =>
    (await db.ideaRepository.findMany({ where: { ideaUuid: uuid }, orderBy: { createdAt: "asc" } })).map(({ repo, proposalUuid }) => [repo, proposalUuid]);
  const approve = async (proposalUuid = draft) => {
    await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "pending" } });
    return proposals.approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user");
  };
  const revoke = (proposalUuid = draft) => proposals.revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
  const ideaEvents = () => bus.emitChange.mock.calls.filter(([event]) => event.entityType === "idea" && event.entityUuid === ideaUuid).length;

  describe("the list of a draft", () => {
    it("takes names and links, keeps the order, and replaces the whole list", async () => {
      const { repositories } = await set(["acme/web", "https://github.com/Acme/Api.git", "github.com/acme/ios"]);
      expect(repositories).toEqual([github("acme/web"), github("Acme/Api"), github("acme/ios")]);
      await set(["acme/ios"]);
      expect(await stored()).toEqual(["acme/ios"]);
      await set([]);
      expect(await stored()).toEqual([]);
      expect(bus.emitChange).toHaveBeenLastCalledWith(expect.objectContaining({ entityType: "proposal", entityUuid: draft, action: "updated" }));
    });

    it.each([
      ["a repository named twice", ["acme/web", "https://github.com/ACME/Web"], "duplicate"],
      ["an unknown host", ["acme/web", "https://gitlab.com/acme/tools"], "unknown_host"],
      ["a text that is no repository", ["web"], "invalid"],
      ["more than 20", [...TWENTY, "acme/last"], "too_many"],
    ])("refuses %s and keeps the list", async (_name, repositories, reason) => {
      await set(["acme/kept"]);
      await expect(set(repositories)).rejects.toMatchObject({ status: 422, details: { reason } });
      expect(await stored()).toEqual(["acme/kept"]);
    });

    it("takes 20, and refuses to add one more", async () => {
      await set(TWENTY);
      expect(await stored()).toEqual(TWENTY);
      await expect(proposals.addProposalRepository(draft, w.companyUuid, "acme/last")).rejects.toMatchObject({ details: { reason: "too_many" } });
    });

    it.each(["pending", "approved", "rejected", "closed"])("cannot change when the proposal is %s", async (status) => {
      await set(["acme/web"]);
      await db.proposal.update({ where: { uuid: draft }, data: { status } });
      await expect(set([])).rejects.toThrow("not in draft status");
      await expect(proposals.addProposalRepository(draft, w.companyUuid, "acme/api")).rejects.toThrow("not in draft status");
      await expect(proposals.removeProposalRepository(draft, w.companyUuid, github("acme/web").url)).rejects.toThrow("not in draft status");
      for (const [change, value] of [["add", "acme/api"], ["remove", github("acme/web").url]] as const) {
        expect(await actions.changeProposalRepositoryAction(draft, change, value)).toEqual({ success: false, error: "The list can change only while the proposal is a draft." });
      }
      const { call } = await tools();
      expect(await call("chorus_pm_set_proposal_repositories", { proposalUuid: draft, repositories: [] })).toMatchObject({ isError: true });
      expect(await stored()).toEqual(["acme/web"]);
    });

    it("cannot be changed from another company", async () => {
      const other = await createWorld(db);
      await expect(proposals.setProposalRepositories(draft, other.companyUuid, ["acme/web"])).rejects.toThrow("not found");
      expect(await stored()).toEqual([]);
    });
  });

  describe("the tools", () => {
    it("set the list, and name the reason of a refusal", async () => {
      const { call } = await tools();
      const result = await call("chorus_pm_set_proposal_repositories", { proposalUuid: draft, repositories: ["acme/web"] });
      expect(JSON.parse(result.text)).toEqual({ proposalUuid: draft, repositories: [github("acme/web")] });
      expect(await call("chorus_pm_set_proposal_repositories", { proposalUuid: draft, repositories: ["acme/web", "Acme/Web"] }))
        .toEqual({ isError: true, text: "Failed to set the repositories: Acme/Web is in the list already" });
      expect(await stored()).toEqual(["acme/web"]);
    });

    it("create a proposal with a list, and none at all when the list is refused", async () => {
      const { call } = await tools();
      const input = { projectUuid: w.projectUuid, title: "New", inputType: "idea", inputUuids: [ideaUuid] };
      const before = await db.proposal.count();
      const refused = await call("chorus_pm_create_proposal", { ...input, repositories: ["https://gitlab.com/a/b"] }).catch((error: Error) => ({ isError: true, text: error.message }));
      expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("GitHub") });
      expect(await db.proposal.count()).toBe(before);
      const created = await call("chorus_pm_create_proposal", { ...input, repositories: ["acme/web"] });
      expect(created.isError).toBe(false);
      const [{ uuid }] = await db.proposal.findMany({ where: { companyUuid: w.companyUuid, title: "New" } });
      expect(await stored(uuid)).toEqual(["acme/web"]);
    });

    it("are missing without proposal:write", async () => {
      expect((await tools(["developer_agent"])).names).not.toContain("chorus_pm_set_proposal_repositories");
    });
  });

  describe("the page's actions", () => {
    it("add and remove", async () => {
      expect(await actions.changeProposalRepositoryAction(draft, "add", " acme/web ")).toEqual({ success: true, repositories: [github("acme/web")] });
      expect(await actions.getProposalRepositoriesAction(draft)).toEqual([github("acme/web")]);
      expect(await actions.changeProposalRepositoryAction(draft, "remove", github("acme/web").url)).toEqual({ success: true, repositories: [] });
    });

    it.each([
      ["gitlab.com/acme/tools", "Only repositories on GitHub can be listed."],
      ["git@gitlab.com:acme/tools.git", "Only repositories on GitHub can be listed."],
      ["web", "Enter a repository as owner/name, or its link."],
      ["acme/web/tree/main", "Enter a repository as owner/name, or its link."],
      ["git@github.com:acme/web.git", "Enter a repository as owner/name, or its link."],
      ["https://www.github.com/acme/web/pull/3", "Enter a repository as owner/name, or its link."],
      ["ACME/web", "This repository is in the list already."],
    ])("explain why %s is refused", async (value, error) => {
      await set(["acme/web"]);
      expect(await actions.changeProposalRepositoryAction(draft, "add", value)).toEqual({ success: false, error });
      expect(await stored()).toEqual(["acme/web"]);
    });

    it("explain a refusal when the proposal is submitted at the same moment", async () => {
      state.db = new Proxy(db, {
        get: (target, key) => key !== "$transaction" ? Reflect.get(target, key) : async (run: Parameters<typeof db.$transaction>[0]) => {
          await db.proposal.update({ where: { uuid: draft }, data: { status: "pending" } });
          return db.$transaction(run);
        },
      });
      try {
        expect(await actions.changeProposalRepositoryAction(draft, "add", "acme/web")).toEqual({ success: false, error: "Proposal not found or not in draft status" });
      } finally {
        state.db = db;
      }
      expect(await stored()).toEqual([]);
    });

    it("are for people who can open the project, and changes for its editors", async () => {
      await set(["acme/web"]);
      state.auth = w.outsider;
      expect(await actions.getProposalRepositoriesAction(draft)).toBeNull();
      expect(await actions.changeProposalRepositoryAction(draft, "add", "acme/api")).toMatchObject({ success: false });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect(await actions.getProposalRepositoriesAction(draft)).toEqual([github("acme/web")]);
      expect(await actions.changeProposalRepositoryAction(draft, "add", "acme/api")).toMatchObject({ success: false });
      state.auth = null;
      expect(await actions.getProposalRepositoriesAction(draft)).toBeNull();
      expect(await stored()).toEqual(["acme/web"]);
    });
  });

  describe("the submission check", () => {
    const note = async () => (await proposals.validateProposal(w.companyUuid, draft)).issues.filter(({ id }) => id === "I-REPOSITORIES");

    it("notes an empty list and still lets the proposal be submitted", async () => {
      expect(await note()).toMatchObject([{ level: "info" }]);
      await proposals.submitProposal(draft, w.companyUuid);
      expect(await db.proposal.findUnique({ where: { uuid: draft } })).toMatchObject({ status: "pending" });
    });

    it("says nothing when repositories are listed or there are no tasks", async () => {
      await set(["acme/web"]);
      expect(await note()).toEqual([]);
      await set([]);
      await db.proposal.update({ where: { uuid: draft }, data: { taskDrafts: [] } });
      expect(await note()).toEqual([]);
    });
  });

  describe("approval", () => {
    it("copies the list to the idea in its order, in the name of the approver", async () => {
      await set(["acme/web", "Acme/Api", "acme/ios"]);
      await approve();
      expect(await ofIdea()).toEqual([["acme/web", draft], ["Acme/Api", draft], ["acme/ios", draft]]);
      expect(await db.ideaRepository.findFirst({ where: { ideaUuid, repo: "Acme/Api" } })).toMatchObject({
        ...github("Acme/Api"), repoKey: "acme/api", companyUuid: w.companyUuid, addedByType: "user", addedByUuid: w.person.actorUuid,
      });
      expect(ideaEvents()).toBe(1);
    });

    it("leaves the origin of a repository the idea has already", async () => {
      await records.recordBranch(w.person, { ideaUuid }, { repository: "Acme/Web", branch: "feat/a" });
      const other = await w.newProposal([ideaUuid], { status: "draft" });
      await set(["acme/api"], other);
      await approve(other);
      await set(["acme/web", "acme/api", "acme/ios"]);
      await approve();
      expect(await ofIdea()).toEqual([["Acme/Web", null], ["acme/api", other], ["acme/ios", draft]]);
    });

    it("tells nobody when the idea did not change", async () => {
      await approve();
      expect(await ofIdea()).toEqual([]);
      expect(ideaEvents()).toBe(0);
    });

    it("gives nothing to a deleted idea or one in another project, and still approves", async () => {
      const gone = await w.newProposal([MISSING], { status: "draft" });
      await set(["acme/web"], gone);
      await approve(gone);
      await set(["acme/web"]);
      await db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("other") } });
      await approve();
      expect(await db.ideaRepository.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
      expect(await db.proposal.count({ where: { uuid: { in: [gone, draft] }, status: "approved" } })).toBe(2);
      expect(await db.task.count({ where: { proposalUuid: { in: [gone, draft] } } })).toBe(2);
    });

    it("still approves and revokes a proposal based on documents", async () => {
      const { uuid } = await db.document.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, type: "prd", title: "PRD", content: "x", createdByUuid: w.person.actorUuid } });
      const based = await w.newProposal([uuid], { inputType: "document", status: "draft" });
      await set(["acme/web"], based);
      await approve(based);
      expect(await db.task.count({ where: { proposalUuid: based } })).toBe(1);
      await revoke(based);
      expect(await db.ideaRepository.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("copies nothing when the approval fails later", async () => {
      await set(["acme/web"]);
      await db.proposal.update({ where: { uuid: draft }, data: { taskDrafts: [{ uuid: "t1", title: "Build", dependsOnDraftUuids: [], acceptanceCriteriaItems: [{ description: 7 }] }] as never } });
      await expect(approve()).rejects.toThrow();
      expect(await ofIdea()).toEqual([]);
      expect(await db.proposal.findUnique({ where: { uuid: draft } })).toMatchObject({ status: "pending" });
    });
  });

  describe("revoking", () => {
    it("removes only what this approval added and nobody used", async () => {
      await records.recordBranch(w.person, { ideaUuid }, { repository: "acme/own", branch: "feat/a" });
      const other = await w.newProposal([ideaUuid], { status: "draft" });
      await set(["acme/other"], other);
      await approve(other);
      await set(["acme/own", "acme/other", "acme/used", "acme/unused"]);
      await approve();
      await records.recordBranch(w.person, { ideaUuid }, { repository: "acme/used", branch: "feat/b" });
      vi.clearAllMocks();
      await revoke();
      expect(await ofIdea()).toEqual([["acme/own", null], ["acme/other", other], ["acme/used", draft]]);
      expect(ideaEvents()).toBe(1);
      expect(await stored()).toEqual(["acme/own", "acme/other", "acme/used", "acme/unused"]);
    });

    it("leaves an idea alone that is in another project now", async () => {
      await set(["acme/web"]);
      await approve();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("other") } });
      vi.clearAllMocks();
      await revoke();
      expect(await ofIdea()).toEqual([["acme/web", draft]]);
      expect(ideaEvents()).toBe(0);
    });

    it("lets the proposal be approved again with another list", async () => {
      await set(["acme/web", "acme/api"]);
      await approve();
      await revoke();
      await set(["acme/api"]);
      await approve();
      expect(await ofIdea()).toEqual([["acme/api", draft]]);
    });
  });
});
