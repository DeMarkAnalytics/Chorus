// The recording rules, access rules and lists, on a real Prisma engine: PGlite, and PostgreSQL when RESEARCH_DATABASE_URL is set.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../../generated/prisma/client";
import { callRoute, createWorld, mcpTools, startDatabase, startPostgresDatabase, type World } from "../../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "idea_branches", "idea-branches") }] : []),
];

const REPO = "acme/web";
const PR = (number: number, repo = REPO) => `https://github.com/${repo}/pull/${number}`;
const MISSING = "00000000-0000-4000-8000-000000000000";

describe.each(backends)("branch records on $name", { timeout: 30_000 }, ({ start }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let taskUuid: string;
  let records: typeof import("../record.service");
  let views: typeof import("../view.service");

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
    records = await import("../record.service");
    views = await import("../view.service");
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  const newTask = async (over: { ideaUuid?: string; proposalUuid?: string; projectUuid?: string } = {}) =>
    (await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Task", createdByUuid: w.person.actorUuid, ...over } })).uuid;
  beforeEach(async () => {
    w = await createWorld(db);
    ideaUuid = await w.newIdea();
    taskUuid = await newTask({ ideaUuid });
    vi.clearAllMocks();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  type Input = { repository?: string; branch?: string; pullRequestUrl?: string; status?: string };
  const record = (input: Input = {}, target: { taskUuid?: string; ideaUuid?: string } = { taskUuid }, auth: AuthContext = w.person) =>
    records.recordBranch(auth, target, { repository: REPO, branch: "feat/a", ...input });
  const rows = () => db.ideaBranch.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { createdAt: "asc" }, include: { tasks: true, repository: true } });
  const refused = (status: number, message: RegExp) => expect.objectContaining({ status, message: expect.stringMatching(message) });
  const hostRead = (uuid: string, data: object) => db.ideaBranch.update({ where: { uuid }, data: { hostReadAt: new Date(), hostCheckedAt: new Date(), ...data } });
  const snapshot = async () => ({
    repositories: await db.ideaRepository.findMany({ orderBy: { uuid: "asc" } }),
    branches: await db.ideaBranch.findMany({ orderBy: { uuid: "asc" }, include: { tasks: true } }),
    activities: await db.activity.count(),
  });

  describe("choosing the record", () => {
    it("creates the repository and the record, and links the task", async () => {
      const view = await record();
      expect(view).toMatchObject({
        branch: "feat/a", branchUrl: "https://github.com/acme/web/tree/feat/a", pullRequest: null, finished: false,
        status: { status: null, source: null, by: null }, repository: { hostId: "github", repo: REPO, url: "https://github.com/acme/web" },
      });
      expect(await rows()).toMatchObject([{ uuid: view.uuid, tasks: [{ taskUuid }], repository: { ideaUuid, repoKey: REPO, proposalUuid: null } }]);
    });

    it("records for an idea without a task", async () => {
      await record({}, { ideaUuid });
      expect(await rows()).toMatchObject([{ tasks: [], repository: { ideaUuid } }]);
    });

    it("the same pull request again updates its record, whatever the branch and the letter case", async () => {
      const first = await record({ pullRequestUrl: PR(1), status: "draft" });
      const second = await record({ repository: "https://github.com/ACME/Web", branch: "feat/b", pullRequestUrl: PR(1, "Acme/Web"), status: "open" });
      expect(second.uuid).toBe(first.uuid);
      expect(second).toMatchObject({ branch: "feat/b", status: { status: "open", source: "report", by: { uuid: w.person.actorUuid, name: "person" } } });
      expect(await rows()).toHaveLength(1);
      expect(await db.ideaRepository.count({ where: { ideaUuid } })).toBe(1);
    });

    it("keeps the branch name that the host gave", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
      await hostRead(uuid, { hostStatus: "open" });
      expect(await record({ branch: "typo", pullRequestUrl: PR(1), status: "open" })).toMatchObject({ uuid, branch: "feat/a" });
    });

    it("a pull request fills in the record of its branch that has none", async () => {
      const { uuid } = await record();
      expect(await record({ pullRequestUrl: PR(1), status: "open" })).toMatchObject({ uuid, pullRequest: { number: 1, url: PR(1) } });
      expect(await rows()).toHaveLength(1);
    });

    it("a second pull request in the same repository gets its own record", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      await record({ pullRequestUrl: PR(2), status: "open" });
      await record({ branch: "feat/b", pullRequestUrl: PR(3), status: "open" });
      expect((await rows()).map((row) => row.prNumber)).toEqual([1, 2, 3]);
    });

    it("a status without a link goes to the newest pull request of the branch, finished or not", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      const second = await record({ pullRequestUrl: PR(2), status: "merged" });
      expect(await record({ status: "closed" })).toMatchObject({ uuid: second.uuid, status: { status: "closed" } });
      expect((await rows()).map((row) => row.reportedStatus)).toEqual(["open", "closed"]);
    });

    it("refuses a status without a link when no record of the branch has a pull request", async () => {
      await expect(record({ status: "open" })).rejects.toEqual(refused(422, /pullRequestUrl/));
      await record({ branch: "feat/b", pullRequestUrl: PR(1), status: "open" });
      await expect(record({ status: "open" })).rejects.toEqual(refused(422, /pullRequestUrl/));
      expect(await rows()).toHaveLength(1);
    });

    it("refuses a late status without a link when a newer record of the branch has no pull request yet", async () => {
      await record({ pullRequestUrl: PR(1), status: "merged" });
      await record({}, { taskUuid: await newTask({ ideaUuid }) });
      const before = await snapshot();
      await expect(record({ status: "closed" })).rejects.toEqual(refused(422, /no pull request yet.*link/));
      expect(await snapshot()).toEqual(before);
    });

    it("only the branch: a finished record of this task is returned unchanged", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      const before = await snapshot();
      bus.emitChange.mockClear();
      expect(await record()).toMatchObject({ uuid, finished: true, status: { status: "merged" } });
      expect(await snapshot()).toEqual(before);
      expect(bus.emitChange).not.toHaveBeenCalled();
    });

    it("only the branch: a finished record of this task comes before a current one of another task", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      const other = await newTask({ ideaUuid });
      const current = await record({}, { taskUuid: other });
      expect(current.uuid).not.toBe(uuid);
      const before = await snapshot();
      expect(await record()).toMatchObject({ uuid, finished: true });
      expect(await snapshot()).toEqual(before);
    });

    it("only the branch: a current record is reused and linked", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
      const other = await newTask({ ideaUuid });
      expect((await record({}, { taskUuid: other })).uuid).toBe(uuid);
      expect((await record({}, { ideaUuid })).uuid).toBe(uuid);
      expect((await rows())[0].tasks.map((link) => link.taskUuid).sort()).toEqual([taskUuid, other].sort());
    });

    it("only the branch: new work on a finished branch gets a new record", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      const fresh = await record({}, { taskUuid: await newTask({ ideaUuid }) });
      expect(fresh.uuid).not.toBe(uuid);
      expect(fresh).toMatchObject({ pullRequest: null, finished: false });
      expect((await record({}, { ideaUuid })).uuid).toBe(fresh.uuid);
      expect(await rows()).toHaveLength(2);
    });

    it.each([
      ["open on the host and reported as merged is still current", "open", "merged", true],
      ["closed on the host and reported as open is finished", "closed", "open", false],
    ])("with a connection the host's status decides: %s", async (_name, hostStatus, status, reused) => {
      await db.gitHostConnection.create({ data: { companyUuid: w.companyUuid, hostId: "github", secret: "x", updatedByUuid: "x" } });
      const { uuid } = await record({ pullRequestUrl: PR(1), status }, { ideaUuid });
      await hostRead(uuid, { hostStatus });
      expect((await record()).uuid === uuid).toBe(reused);
      expect(await rows()).toHaveLength(reused ? 1 : 2);
    });

    it("a record created later is newer, also when this server's clock is behind", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      const [first] = await rows();
      await db.ideaBranch.update({ where: { uuid: first.uuid }, data: { createdAt: new Date(Date.now() + 60_000) } });
      const second = await record({ pullRequestUrl: PR(2), status: "open" });
      expect((await record({ status: "approved" })).uuid).toBe(second.uuid);
    });
  });

  it.each([
    ["a pull request of another repository", { pullRequestUrl: PR(1, "acme/api"), status: "open" }, /another repository/],
    ["an unknown host", { repository: "https://git.example.com/acme/web" }, /Unknown repository.*GitHub/],
    ["a pull request link of an unknown host", { pullRequestUrl: "https://git.example.com/acme/web/pull/1", status: "open" }, /not a link to a pull request/],
    ["a pull request without a status", { pullRequestUrl: PR(1) }, /status/],
    ["an unknown status", { pullRequestUrl: PR(1), status: "ready" }, /status/],
    ["a branch name that git refuses", { branch: "a..b" }, /branch/],
  ])("refuses %s and stores nothing", async (_name, input, message) => {
    await expect(record(input)).rejects.toEqual(refused(422, message));
    expect((await snapshot()).repositories.filter((repository) => repository.ideaUuid === ideaUuid)).toEqual([]);
  });

  describe("whose idea it is", () => {
    const NO_IDEA = /no idea in its project/;

    it("takes the first input idea of a task's proposal", async () => {
      const proposalUuid = await w.newProposal([ideaUuid, await w.newIdea()]);
      await record({}, { taskUuid: await newTask({ proposalUuid }) });
      expect(await rows()).toMatchObject([{ repository: { ideaUuid } }]);
    });

    it("refuses neither and both of task and idea", async () => {
      await expect(record({}, {})).rejects.toEqual(refused(422, /either/));
      await expect(record({}, { taskUuid, ideaUuid })).rejects.toEqual(refused(422, /either/));
    });

    it("refuses a task without an idea, and a task whose idea is in another project with the same message", async () => {
      const elsewhere = await db.idea.create({ data: { companyUuid: w.companyUuid, projectUuid: await w.newProject("other"), title: "Hidden", createdByUuid: "x" } });
      const before = await snapshot();
      const messages = await Promise.all([
        await newTask(),
        await newTask({ ideaUuid: elsewhere.uuid }),
        await newTask({ proposalUuid: await w.newProposal([elsewhere.uuid]) }),
        await newTask({ proposalUuid: await w.newProposal([MISSING]) }),
      ].map((uuid) => record({}, { taskUuid: uuid }).then(() => "recorded", (error: Error) => error.message)));
      expect(messages[0]).toMatch(NO_IDEA);
      expect(new Set(messages).size).toBe(1);
      expect(await snapshot()).toEqual(before);
    });

    it("answers for a hidden idea or task as for a missing one, and changes nothing", async () => {
      const { uuid } = await record();
      const before = await snapshot();
      const answer = (call: Promise<unknown>) => call.then(() => "allowed", (error: Error & { status?: number }) => [error.name, error.message, error.status]);
      for (const act of [
        (auth: AuthContext, idea: string) => record({}, { ideaUuid: idea }, auth),
        (auth: AuthContext, idea: string) => records.updateBranchRecord(auth, idea, uuid, { branch: "x" }),
        (auth: AuthContext, idea: string) => records.removeBranchRecord(auth, idea, uuid),
      ]) {
        const hidden = await answer(act(w.outsider, ideaUuid));
        expect(hidden).toEqual(await answer(act(w.person, MISSING)));
        expect(hidden).not.toBe("allowed");
      }
      expect(await answer(record({}, { taskUuid }, w.outsider))).toEqual(await answer(record({}, { taskUuid: MISSING })));
      expect(await snapshot()).toEqual(before);
    });

    it("a viewer can't record, change or remove", async () => {
      const { uuid, repository } = await record();
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      const before = await snapshot();
      for (const call of [
        () => record({ branch: "x" }, { taskUuid }, w.outsider),
        () => records.updateBranchRecord(w.outsider, ideaUuid, uuid, { branch: "x" }),
        () => records.removeBranchRecord(w.outsider, ideaUuid, uuid),
        () => records.removeIdeaRepository(w.outsider, ideaUuid, repository.uuid),
      ]) await expect(call()).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
    });

    it("a quick task that was linked to another idea leaves the old records alone and out of sight", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      const newIdea = await w.newIdea({ title: "New" });
      await db.task.update({ where: { uuid: taskUuid }, data: { ideaUuid: newIdea } });
      expect(await views.listTaskBranches(w.companyUuid, taskUuid)).toEqual([]);
      expect(await views.listIdeaBranches(w.companyUuid, ideaUuid)).toMatchObject([{ branches: [{ pullRequest: { number: 1 }, tasks: [] }] }]);
      const [old] = await rows();
      const fresh = await record({ pullRequestUrl: PR(1), status: "merged" });
      expect(fresh.uuid).not.toBe(old.uuid);
      expect((await rows()).find((row) => row.uuid === old.uuid)).toEqual(old);
      expect((await views.listTaskBranches(w.companyUuid, taskUuid)).map((view) => view.uuid)).toEqual([fresh.uuid]);
    });

    it("a task in another project than its records' idea shows none, and the idea doesn't show the task", async () => {
      await record();
      await db.task.update({ where: { uuid: taskUuid }, data: { projectUuid: await w.newProject("other") } });
      expect(await views.listTaskBranches(w.companyUuid, taskUuid)).toEqual([]);
      expect(await views.listIdeaBranches(w.companyUuid, ideaUuid)).toMatchObject([{ branches: [{ tasks: [] }] }]);
    });
  });

  describe("correcting a record", () => {
    const FACTS = { headSha: "abc", additions: 1, deletions: 2, changedFiles: 3, canMerge: false, hostError: "timeout",
      hasConflict: true, changesRequested: true, approvedSha: "abc", approvalUnread: true, reviews: [{ id: "r1" }],
      checksSha: "abc", checksState: "failed", checksFailed: [{ name: "build", url: null }], checksReadAt: new Date(), checksError: "timeout" };
    const update = (uuid: string, input: object) => records.updateBranchRecord(w.person, ideaUuid, uuid, input);

    it("another pull request clears every fact of the old one, also when that was merged", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      await hostRead(uuid, { ...FACTS, hostStatus: "merged", mergedAt: new Date() });
      await expect(update(uuid, { pullRequestUrl: PR(2) })).rejects.toEqual(refused(422, /status/));
      expect(await update(uuid, { pullRequestUrl: PR(2), status: "open" })).toMatchObject({ finished: false, status: { status: "open", source: "report" } });
      expect((await rows())[0]).toMatchObject({
        prNumber: 2, prUrl: PR(2), reportedStatus: "open", hostStatus: null, hostReadAt: null, hostCheckedAt: null, hostError: null,
        headSha: null, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: null,
        hasConflict: null, changesRequested: null, approvedSha: null, approvalUnread: false, reviews: null,
        checksSha: null, checksState: null, checksFailed: null, checksReadAt: null, checksError: null,
      });
    });

    it("removing the pull request clears its report too", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      expect(await update(uuid, { pullRequestUrl: null })).toMatchObject({ pullRequest: null, finished: false, status: { status: null } });
      expect((await rows())[0]).toMatchObject({ prUrl: null, reportedStatus: null, reportedAt: null, reportedByUuid: null, reportedByType: null });
    });

    it("the same pull request keeps its facts, and a report can't replace merged from the host", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
      await hostRead(uuid, { hostStatus: "merged", headSha: "abc" });
      expect(await update(uuid, { branch: "feat/b", pullRequestUrl: PR(1), status: "open" }))
        .toMatchObject({ branch: "feat/b", finished: true, status: { status: "merged", source: "host" }, pullRequest: { headSha: "abc" } });
      expect(await record({ pullRequestUrl: PR(1), status: "closed" })).toMatchObject({ status: { status: "merged", source: "host" } });
    });

    it("refuses another repository, a duplicate, a status without a pull request, and nothing to change", async () => {
      const first = await record({ pullRequestUrl: PR(1), status: "open" });
      const second = await record({ branch: "feat/b" });
      const third = await record({ branch: "feat/c" });
      const before = await snapshot();
      await expect(update(first.uuid, { pullRequestUrl: PR(1, "acme/api"), status: "open" })).rejects.toEqual(refused(422, /another repository/));
      await expect(update(second.uuid, { pullRequestUrl: PR(1), status: "open" })).rejects.toEqual(refused(409, /pull request already/));
      await expect(update(third.uuid, { branch: "feat/b" })).rejects.toEqual(refused(409, /branch already/));
      await expect(update(second.uuid, { status: "open" })).rejects.toEqual(refused(422, /needs a pull request/));
      await expect(update(second.uuid, {})).rejects.toEqual(refused(422, /branch, pullRequestUrl or status/));
      expect(await snapshot()).toEqual(before);
    });
  });

  it("removes only a record or repository of that idea, and a repository only when it is empty", async () => {
    const { uuid, repository } = await record();
    const other = await w.newIdea();
    await expect(records.removeBranchRecord(w.person, other, uuid)).rejects.toEqual(refused(404, /not found/));
    await expect(records.updateBranchRecord(w.person, other, uuid, { branch: "x" })).rejects.toEqual(refused(404, /not found/));
    await expect(records.removeIdeaRepository(w.person, other, repository.uuid)).rejects.toEqual(refused(404, /not found/));
    await expect(records.removeIdeaRepository(w.person, ideaUuid, repository.uuid)).rejects.toEqual(refused(409, /still has/));
    await records.removeBranchRecord(w.person, ideaUuid, uuid);
    expect(await views.listIdeaBranches(w.companyUuid, ideaUuid)).toMatchObject([{ repo: REPO, branches: [] }]);
    expect(await db.ideaBranchTask.count({ where: { branchUuid: uuid } })).toBe(0);
    await records.removeIdeaRepository(w.person, ideaUuid, repository.uuid);
    expect(await views.listIdeaBranches(w.companyUuid, ideaUuid)).toEqual([]);
  });

  it("writes an activity for each change, updates the open pages, and notifies nobody", async () => {
    const agent = await w.newAgent("Builder", ["developer_agent"]);
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid } });
    const { uuid, repository } = await record({ pullRequestUrl: PR(1), status: "open" }, { taskUuid }, agent);
    await records.updateBranchRecord(agent, ideaUuid, uuid, { status: "merged" });
    await records.removeBranchRecord(agent, ideaUuid, uuid);
    await records.removeIdeaRepository(agent, ideaUuid, repository.uuid);
    const activities = await db.activity.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { id: "asc" } });
    expect(activities.map(({ action, targetType, targetUuid, actorUuid }) => [action, targetType, targetUuid, actorUuid])).toEqual(
      ["branch_recorded", "branch_record_changed", "branch_record_removed", "repository_removed"].map((action) => [action, "idea", ideaUuid, agent.actorUuid]),
    );
    expect(activities[0].value).toEqual({ repo: REPO, branch: "feat/a", pullRequest: 1, status: "open", taskUuid });
    const { handleActivity } = await import("@/services/notification-listener");
    const published = bus.emit.mock.calls.filter(([name]) => name === "activity").map(([, event]) => event);
    expect(published).toHaveLength(4);
    for (const event of published) await handleActivity(event);
    expect(await db.notification.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    const updates = bus.emitChange.mock.calls.map(([event]) => `${event.entityType}:${event.entityUuid}`);
    expect(updates).toEqual([`idea:${ideaUuid}`, `task:${taskUuid}`, `idea:${ideaUuid}`, `task:${taskUuid}`, `idea:${ideaUuid}`, `task:${taskUuid}`, `idea:${ideaUuid}`]);
  });

  describe("deleting and moving", () => {
    const left = async () => ({
      repositories: await db.ideaRepository.count({ where: { companyUuid: w.companyUuid } }),
      branches: await db.ideaBranch.count({ where: { companyUuid: w.companyUuid } }),
      links: await db.ideaBranchTask.count({ where: { taskUuid } }),
    });

    it.each([
      ["idea", async () => (await import("@/services/idea.service")).deleteIdea(ideaUuid)],
      ["project", async () => (await import("@/services/project.service")).deleteProject(w.companyUuid, w.projectUuid, w.person)],
      ["project group", async () => {
        const group = await db.projectGroup.create({ data: { companyUuid: w.companyUuid, name: "group" } });
        await db.projectGroupMember.create({ data: { companyUuid: w.companyUuid, groupUuid: group.uuid, userUuid: w.person.actorUuid, role: "admin" } });
        await db.project.update({ where: { uuid: w.projectUuid }, data: { groupUuid: group.uuid } });
        expect(await (await import("@/services/project-group.service")).deleteProjectGroup(w.companyUuid, group.uuid, true, w.person)).toBe(true);
      }],
      ["company", async () => {
        const { id } = await db.company.findUniqueOrThrow({ where: { uuid: w.companyUuid } });
        await (await import("@/services/company.service")).deleteCompany(id);
      }],
    ])("deleting the %s leaves no rows", async (_name, remove) => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      await record({ repository: "acme/api" }, { ideaUuid });
      expect(await left()).toEqual({ repositories: 2, branches: 2, links: 1 });
      await remove();
      expect(await left()).toEqual({ repositories: 0, branches: 0, links: 0 });
    });

    it("deleting the task keeps the record without its link", async () => {
      await record();
      await (await import("@/services/task.service")).deleteTask(taskUuid);
      expect(await left()).toEqual({ repositories: 1, branches: 1, links: 0 });
    });

    it("moving the idea keeps its records, also on its tasks", async () => {
      const { uuid } = await record();
      const target = await w.newProject("target");
      await (await import("@/services/idea.service")).moveIdea(w.companyUuid, ideaUuid, target, w.person.actorUuid, "user", w.person);
      expect(await views.listIdeaBranches(w.companyUuid, ideaUuid)).toMatchObject([{ branches: [{ uuid, tasks: [{ uuid: taskUuid }] }] }]);
      expect(await views.listTaskBranches(w.companyUuid, taskUuid)).toMatchObject([{ uuid }]);
    });
  });

  it("the tools record, list and remove, and answer a refusal as an error", async () => {
    const agent = await w.newAgent("Builder", ["developer_agent"]);
    const { registerDeveloperTools } = await import("@/mcp/tools/developer");
    const { registerPublicTools } = await import("@/mcp/tools/public");
    const tools = mcpTools((server) => { registerDeveloperTools(server, agent); registerPublicTools(server, agent); });
    const call = async (name: string, input: Record<string, unknown>) => JSON.parse((await tools.call(name, input)).text);
    const branch = "docs/editor's-notes";
    const recorded = await call("chorus_record_branch", { taskUuid, repository: REPO, branch, pullRequestUrl: PR(1), status: "open" });
    const plain = await call("chorus_record_branch", { ideaUuid, repository: "acme/api", branch: "feat/DOCS_v2.0" });
    const marked = { branch, branchNameWarning: expect.stringContaining("Do not paste it into a shell command") };
    expect(plain).not.toHaveProperty("branchNameWarning");
    const status = { status: "open", source: "report", at: expect.any(String), by: { type: "agent", uuid: agent.actorUuid, name: "Builder" }, problem: "not_connected" };
    expect(recorded).toMatchObject({ ...marked, status });
    const idea = await call("chorus_get_idea", { ideaUuid });
    expect(idea.repositories).toMatchObject([
      { repo: REPO, branches: [{ uuid: recorded.uuid, ...marked, status, tasks: [{ uuid: taskUuid }] }] },
      { repo: "acme/api", branches: [{ tasks: [] }] },
    ]);
    expect(idea.repositories[1].branches[0]).not.toHaveProperty("branchNameWarning");
    expect((await call("chorus_get_task", { taskUuid })).branches).toMatchObject([{ uuid: recorded.uuid, ...marked, status, repository: { repo: REPO } }]);
    const { activities } = await call("chorus_get_activity", { projectUuid: w.projectUuid });
    const branchActivities = activities.filter(({ action }: { action: string }) => action === "branch_recorded");
    const branchActivity = branchActivities.find(({ value }: { value: { repo: string } }) => value.repo === REPO);
    expect(branchActivity.value).toMatchObject(marked);
    await db.activity.update({ where: { uuid: branchActivity.uuid }, data: { value: JSON.stringify({
      repo: REPO, branch, pullRequest: 1, status: "open", taskUuid,
    }) } });
    const historical = (await call("chorus_get_activity", { projectUuid: w.projectUuid })).activities
      .find(({ uuid }: { uuid: string }) => uuid === branchActivity.uuid);
    expect(typeof historical.value).toBe("string");
    expect(JSON.parse(historical.value)).toMatchObject(marked);
    expect(branchActivities.find(({ value }: { value: { repo: string } }) => value.repo === "acme/api").value).not.toHaveProperty("branchNameWarning");
    expect(await tools.call("chorus_record_branch", { taskUuid, repository: REPO, branch: "feat/b", status: "open" }))
      .toEqual({ isError: true, text: expect.stringMatching(/pullRequestUrl/) });
    await expect(tools.call("chorus_record_branch", { repository: REPO, branch: "feat/b" })).rejects.toThrow(/either taskUuid or ideaUuid/);
    expect(await call("chorus_remove_branch_record", { ideaUuid, branchUuid: recorded.uuid })).toEqual({ removed: recorded.uuid });
    expect(await tools.call("chorus_remove_branch_record", { ideaUuid, branchUuid: recorded.uuid })).toMatchObject({ isError: true });
  });

  it("the central project check guards both tools", async () => {
    const { authorizeToolProjectAccess } = await import("@/mcp/tools/project-access");
    const { getToolProjectAccessPolicy } = await import("@/mcp/tools/permission-map");
    const { uuid } = await record();
    const agent = await w.newAgent("Builder", ["developer_agent"]);
    const reader = await w.newAgent("Reader", [], ["idea:read", "task:read"]);
    const outside = { ...agent, actorUuid: (await db.agent.create({ data: { companyUuid: w.companyUuid, ownerUuid: w.outsider.actorUuid, name: "Outside", roles: ["developer_agent"] } })).uuid, ownerUuid: w.outsider.actorUuid };
    for (const [tool, input] of [
      ["chorus_record_branch", { taskUuid }], ["chorus_record_branch", { ideaUuid }], ["chorus_remove_branch_record", { ideaUuid, branchUuid: uuid }],
    ] as const) {
      const check = (auth: typeof agent) => authorizeToolProjectAccess(tool, input, auth, getToolProjectAccessPolicy(tool));
      await expect(check(agent)).resolves.toMatchObject([{ projectUuid: w.projectUuid }]);
      await expect(check(reader)).rejects.toThrow(/task:write/);
      await expect(check(outside)).rejects.toThrow(/not found/);
    }
  });

  it("a refusal that belongs to one field of the form carries its reason", async () => {
    const reason = async (call: Promise<unknown>) => (await call.then(() => null, (error) => error)).details;
    const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
    const other = await record({ branch: "feat/b" });
    await record({ branch: "feat/c" });
    const update = (input: object) => reason(records.updateBranchRecord(w.person, ideaUuid, other.uuid, input));
    expect(await reason(record({ repository: "gitlab.com/acme/web" }))).toEqual({ reason: "unknown_host" });
    expect(await reason(record({ repository: "web" }))).toEqual({ reason: "invalid" });
    expect(await reason(record({ branch: "a..b" }))).toEqual({ reason: "branch_invalid" });
    expect(await reason(record({ pullRequestUrl: "https://gitlab.com/acme/web/-/merge_requests/9", status: "open" }))).toEqual({ reason: "not_a_pull_request" });
    expect(await reason(record({ pullRequestUrl: PR(7, "acme/API"), status: "open" }))).toEqual({ reason: "other_repository", found: "acme/API", expected: REPO });
    expect(await update({ pullRequestUrl: PR(7, "acme/API"), status: "open" })).toEqual({ reason: "other_repository", found: "acme/API", expected: REPO });
    expect(await update({ pullRequestUrl: PR(1), status: "open" })).toEqual({ reason: "pull_request_taken" });
    expect(await update({ branch: "feat/c" })).toEqual({ reason: "branch_taken" });
    // Not about one field.
    expect(await reason(records.updateBranchRecord(w.person, ideaUuid, uuid, {}))).toBeUndefined();
  });

  it("the task route returns only the task's own records, by repository", async () => {
    const { GET } = await import("@/app/api/tasks/[uuid]/branches/route");
    const get = async (auth: AuthContext | null) => {
      state.auth = auth;
      return callRoute(GET, { uuid: taskUuid }, undefined, "GET");
    };
    expect(await get(w.person)).toMatchObject({ status: 200, body: { data: { ideaUuid: null, repositories: [] } } });
    const mine = await record({ pullRequestUrl: PR(1), status: "merged" });
    await record({ repository: "acme/api" });
    await record({ branch: "feat/next" });
    await record({ branch: "feat/other" }, { taskUuid: await newTask({ ideaUuid }) });
    await record({ branch: "feat/idea" }, { ideaUuid });
    const { data } = (await get(w.person)).body;
    expect(data.ideaUuid).toBe(ideaUuid);
    expect(data.repositories.map((entry: { repo: string; branches: { branch: string }[] }) => [entry.repo, entry.branches.map(({ branch }) => branch)]))
      .toEqual([[REPO, ["feat/a", "feat/next"]], ["acme/api", ["feat/a"]]]);
    expect(data.repositories[0].branches[0]).toMatchObject({ uuid: mine.uuid, pullRequest: { number: 1 }, finished: true });
    expect(data.repositories[0].branches[0]).not.toHaveProperty("tasks");

    expect((await get(null)).status).toBe(401);
    expect((await get(w.outsider)).status).toBe(404);
    expect((await get(await w.newAgent("Ideas", [], ["idea:read"]))).status).toBe(403);
    expect((await get(await w.newAgent("Tasks", [], ["task:read"]))).status).toBe(200);
    // The idea is now in a project that the caller may not see, so its UUID isn't given either.
    await db.task.update({ where: { uuid: taskUuid }, data: { projectUuid: await w.newProject("other") } });
    expect(await views.listTaskRepositories(w.companyUuid, taskUuid)).toEqual({ ideaUuid: null, ideaBranch: null, repositories: [] });
  });

  it("the routes list, record, correct and remove", async () => {
    const list = await import("@/app/api/ideas/[uuid]/branches/route");
    const one = await import("@/app/api/ideas/[uuid]/branches/[branchUuid]/route");
    const repositories = await import("@/app/api/ideas/[uuid]/repositories/[repositoryUuid]/route");
    const idea = { uuid: ideaUuid };
    const calls = async (branchUuid: string, repositoryUuid: string) => ({
      get: (await callRoute(list.GET, idea, undefined, "GET")).status,
      post: (await callRoute(list.POST, idea, { repository: REPO, branch: "feat/x" })).status,
      patch: (await callRoute(one.PATCH, { ...idea, branchUuid }, { branch: "feat/y" }, "PATCH")).status,
      remove: (await callRoute(one.DELETE, { ...idea, branchUuid }, undefined, "DELETE")).status,
      removeRepository: (await callRoute(repositories.DELETE, { ...idea, repositoryUuid }, undefined, "DELETE")).status,
    });
    const { uuid, repository } = await record();
    state.auth = null;
    expect(await calls(uuid, repository.uuid)).toEqual({ get: 401, post: 401, patch: 401, remove: 401, removeRepository: 401 });
    state.auth = w.outsider;
    expect(await calls(uuid, repository.uuid)).toEqual({ get: 404, post: 404, patch: 404, remove: 404, removeRepository: 404 });
    state.auth = await w.newAgent("Reader", [], ["idea:read"]);
    expect(await calls(uuid, repository.uuid)).toEqual({ get: 200, post: 403, patch: 403, remove: 403, removeRepository: 403 });
    state.auth = w.person;
    expect(await callRoute(list.POST, idea, { repository: REPO, branch: "feat/b", pullRequestUrl: PR(4) })).toMatchObject({ status: 422 });
    expect(await calls(uuid, repository.uuid)).toEqual({ get: 200, post: 200, patch: 200, remove: 200, removeRepository: 409 });
    expect((await callRoute(list.GET, idea, undefined, "GET")).body.data.repositories).toMatchObject([{ repo: REPO, branches: [{ branch: "feat/x" }] }]);
  });
});
