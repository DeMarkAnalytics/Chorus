// What the pages show about shared pull requests: the sections of an idea, the state on a task, and "PR not merged yet" in the list.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import { callRoute, createWorld, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
vi.mock("@/services/idea-branches/refresh", async (original) => ({ ...(await original<object>()), startRefresh: vi.fn() }));
// The messages run in the background, so their queries would be counted with those of the list.
// Not built from the original: loading it here would give the services that it imports the real functions.
vi.mock("@/services/pull-request-review-notice.service", () => ({ startReviewRefresh: vi.fn(), startReviewRefreshOfTasks: vi.fn(), refreshReviewState: vi.fn() }));
vi.mock("@/services/task-set-notice.service", () => ({ startSetRefresh: vi.fn(), startIdeaSetRefresh: vi.fn() }));

import { GET as ideaRoute } from "@/app/api/ideas/[uuid]/branches/route";
import { GET as taskRoute } from "@/app/api/tasks/[uuid]/branches/route";
import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch } from "@/services/idea-branches/record.service";
import { doneIdeasAwaitingMerge, getTrackerGroups } from "@/services/idea.service";
import { listReviewGroups, recordFinalReview } from "@/services/pull-request-review.service";
import type { IdeaReviewView, PullRequestStateView } from "@/services/pull-request-review-view.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "pr_review_view", "pull-request-review-view") }] : []),
];
const [WEB, API, KIT] = ["acme/web", "acme/api", "acme/kit"];
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const [A, B] = ["a", "b"].map((digit) => digit.repeat(40));

describe.each(backends)("showing shared pull requests on $name", { timeout: 30_000 }, ({ start }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let homer: AgentAuthContext;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  let tasks: string[];

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  const newTask = async (proposal: string, title: string, status = "done") => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid: proposal, title, status, createdByUuid: w.person.actorUuid,
  } })).uuid;
  /** An idea with the option on and every task finished. */
  const newIdea = async (title: string) => {
    const uuid = await w.newIdea({ title });
    await db.idea.update({ where: { uuid }, data: { useFeatureBranch: true, assigneeType: "agent", assigneeUuid: homer.actorUuid } });
    const proposal = await w.newProposal([uuid], { status: "approved" });
    return { uuid, proposal, branch: suggestBranchName(uuid, title), tasks: [await newTask(proposal, "Library"), await newTask(proposal, "App")] };
  };
  type Target = { taskUuid?: string; ideaUuid?: string };
  const report = async (number: number | null, over: object = {}, target: Target = { ideaUuid }) => (await recordBranch(w.person, target, {
    repository: WEB, branch, ...(number !== null && { pullRequestUrl: PR(number), status: "open", headSha: A, canMerge: true, changedLines: 10, changedFiles: 2 }), ...over,
  })).uuid;
  const passReview = async (branchUuid: string, headSha = A, kind = "full") => {
    const { uuid } = await db.comment.create({ data: { companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "agent", authorUuid: homer.actorUuid, content: "VERDICT: PASS" } });
    await recordFinalReview(homer, ideaUuid, { kind, result: "pass", pullRequests: [{ branchUuid, headSha }], ...(kind !== "main_update" && { commentUuid: uuid }) });
  };
  const get = async <T>(route: unknown, uuid: string) => ((await callRoute(route, { uuid }, undefined, "GET")) as { body: { data: { review: T } } }).body.data.review;
  const ideaReview = () => get<IdeaReviewView | null>(ideaRoute, ideaUuid);
  const taskReview = (uuid: string) => get<{ pullRequests: PullRequestStateView[] } | null>(taskRoute, uuid);
  const sections = async () => (await ideaReview())!.sections.map(({ taskSet, other, repositories }) => [other ? "other" : taskSet?.title ?? null, repositories.map(({ branchUuids }) => branchUuids)]);
  const addSets = async () => {
    for (const [index, title] of ["First", "Second"].entries()) {
      const { uuid } = await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title } });
      await db.task.update({ where: { uuid: tasks[index] }, data: { taskSetUuid: uuid } });
    }
  };

  beforeEach(async () => {
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["pm_agent"]);
    ({ uuid: ideaUuid, proposal: proposalUuid, branch, tasks } = await newIdea("CSV export"));
    state.auth = w.person;
  });

  describe("an idea's page", () => {
    it("has the state of each pull request and what its branch still needs, with the limits of the size", async () => {
      const web = await report(1, { changedLines: 12_480, changedFiles: 163 });
      await report(null, { repository: API });
      await db.task.update({ where: { uuid: tasks[0] }, data: { status: "in_progress" } });
      expect(await ideaReview()).toEqual({
        sections: [{ taskSet: null, other: false, repositories: [{ uuid: expect.any(String), branchUuids: [web] }, { uuid: expect.any(String), branchUuids: [expect.any(String)] }] }],
        pullRequests: [{
          branchUuid: web, state: "not_finished", source: "report", at: expect.any(String), by: { type: "user", uuid: w.person.actorUuid, name: "person" },
          reviewedSha: null, reviewedAt: null, reviewedBy: null, size: { lines: 12_480, files: 163, tooLarge: true },
          group: { tasks: { finished: 1, total: 2 }, canLeaveDraft: false, missing: ["tasks_open", "pull_request", "final_review"], missingPullRequests: [{ repository: API, closed: false }] },
        }],
        needsAssignee: false, sizeLimits: { lines: 10_000, files: 150 },
      });
    });

    it("tells a repository whose only pull request was closed from one without any", async () => {
      await report(1);
      await report(7, { repository: API, pullRequestUrl: PR(7, API), status: "closed" });
      await report(null, { repository: KIT });
      const { group } = (await ideaReview())!.pullRequests[0];
      expect(group.missingPullRequests).toEqual([{ repository: API, closed: true }, { repository: KIT, closed: false }]);
    });

    it("names who recorded the review that counts, and nobody after a failed one", async () => {
      const web = await report(1);
      const reviewed = async () => (await ideaReview())!.pullRequests[0];
      await passReview(web);
      const by = { type: "agent", uuid: homer.actorUuid, name: "Homer" };
      const first = await reviewed();
      expect(first).toMatchObject({ state: "ready", reviewedSha: A, reviewedAt: expect.any(String), reviewedBy: by });
      // An update from main covers a newer commit, but is no review: the time and the name stay.
      await report(1, { headSha: B });
      await passReview(web, B, "main_update");
      expect(await reviewed()).toMatchObject({ state: "ready", reviewedSha: B, reviewedAt: first.reviewedAt, reviewedBy: by });
      const { uuid: commentUuid } = await db.comment.create({ data: { companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "agent", authorUuid: homer.actorUuid, content: "VERDICT: FAIL" } });
      await recordFinalReview(homer, ideaUuid, { kind: "full", result: "fail", commentUuid, pullRequests: [{ branchUuid: web, headSha: B }] });
      expect(await reviewed()).toMatchObject({ state: "not_finished", reviewedSha: null, reviewedAt: null, reviewedBy: null });
    });

    it("has a section for each set and one for the rest", async () => {
      await addSets();
      const first = await report(1);
      const second = await report(2, { branch: `${branch}-set-2` });
      const outside = await report(3, { branch: "fix/other" });
      expect(await sections()).toEqual([["First", [[first]]], ["Second", [[second]]], ["other", [[outside]]]]);
      // Shown under its state only when it is on a shared branch.
      expect((await ideaReview())!.pullRequests.map(({ branchUuid }) => branchUuid)).toEqual([first, second]);
    });

    it("a task's own pull request after the merge is shown under the set of the task", async () => {
      await addSets();
      const merged = await report(1, { status: "merged" }, { taskUuid: tasks[0] });
      const own = await report(4, { branch: "task/own" }, { taskUuid: tasks[0] });
      expect(await sections()).toEqual([["First", [[merged, own]]]]);
    });

    it("a repository without a record comes first, without a heading", async () => {
      await addSets();
      const second = await report(2, { branch: `${branch}-set-2` });
      await db.ideaRepository.create({ data: { companyUuid: w.companyUuid, ideaUuid, hostId: "github", repo: API, repoKey: API, url: `https://github.com/${API}`, addedByType: "user", addedByUuid: w.person.actorUuid } });
      expect(await sections()).toEqual([[null, [[]]], ["Second", [[second]]]]);
    });

    it("says that someone must be assigned only while an open pull request lacks a review", async () => {
      const needs = async () => (await ideaReview())!.needsAssignee;
      const web = await report(1);
      expect(await needs()).toBe(false);
      await passReview(web);
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: null, assigneeUuid: null } });
      expect(await needs()).toBe(false);
      await report(1, { headSha: B });
      expect(await needs()).toBe(true);
      await report(1, { headSha: B, status: "merged" });
      expect(await needs()).toBe(false);
    });

    it("gets nothing of this while the option is off", async () => {
      await report(1);
      expect(await ideaReview()).not.toBeNull();
      await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } });
      expect(await ideaReview()).toBeNull();
      expect(await taskReview(tasks[0])).toBeNull();
    });
  });

  it("a task has the state of its own pull request and of no other", async () => {
    const web = await report(1, {}, { taskUuid: tasks[0] });
    await report(7, { repository: API, pullRequestUrl: PR(7, API) }, { taskUuid: tasks[1] });
    expect(await taskReview(tasks[0])).toEqual({ pullRequests: [{ branchUuid: web, state: "not_finished", source: "report", at: expect.any(String), by: expect.objectContaining({ name: "person" }) }] });
    // Its records are elsewhere, so it has no state of a shared branch.
    const own = await newTask(proposalUuid, "Own");
    await report(9, { branch: "task/own" }, { taskUuid: own });
    const { pullRequests } = (await taskReview(own))!;
    expect(pullRequests.map(({ branchUuid }) => branchUuid)).not.toContain(web);
  });

  describe("PR not merged yet", () => {
    const listed = async () => Object.fromEntries(Object.values((await getTrackerGroups(w.companyUuid, w.projectUuid)).groups).flat().map(({ title, derivedStatus, awaitsMerge }) => [title, [derivedStatus, awaitsMerge]]));

    it("is on a finished idea with an open pull request, and goes away after the merge", async () => {
      await report(1);
      expect(await listed()).toEqual({ "CSV export": ["done", true] });
      await report(1, { status: "merged" });
      expect(await listed()).toEqual({ "CSV export": ["done", false] });
    });

    it.each<[string, () => Promise<unknown>]>([
      ["work goes on", () => db.task.update({ where: { uuid: tasks[0] }, data: { status: "in_progress" } })],
      ["the option is off", () => db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } })],
      ["no pull request is recorded", async () => { await db.ideaBranch.deleteMany({ where: { companyUuid: w.companyUuid } }); await report(null); }],
    ])("isn't there while %s", async (_name, change) => {
      await report(1);
      expect((await listed())["CSV export"][1]).toBe(true);
      await change();
      expect((await listed())["CSV export"][1]).toBe(false);
    });

    it("a theme never has it", async () => {
      await report(1);
      const idea = { uuid: ideaUuid, derivedStatus: "done" as const };
      expect([...await doneIdeasAwaitingMerge(w.companyUuid, [{ ...idea, isContainer: false }])]).toEqual([ideaUuid]);
      expect([...await doneIdeasAwaitingMerge(w.companyUuid, [{ ...idea, isContainer: true }])]).toEqual([]);
    });

    it("the list needs the same number of queries for one idea and for many", async () => {
      const count = async () => {
        const queries: string[] = [];
        state.db = db.$extends({ query: { $allOperations: ({ model, operation, args, query }) => { queries.push(`${model}.${operation}`); return query(args); } } });
        try { return { ideas: Object.values(await listed()).filter(([, awaits]) => awaits).length, queries }; } finally { state.db = db; }
      };
      const web = await report(1);
      await passReview(web);
      const one = await count();
      for (const number of [2, 3, 4, 5]) {
        const idea = await newIdea(`Idea ${number}`);
        await report(number, { branch: idea.branch }, { ideaUuid: idea.uuid });
        await report(number + 10, { branch: idea.branch, repository: API, pullRequestUrl: PR(number + 10, API) }, { ideaUuid: idea.uuid });
      }
      const many = await count();
      expect([one.ideas, many.ideas]).toEqual([1, 5]);
      expect(many.queries).toEqual(one.queries);
    });
  });

  it("the tools name who recorded the review too", async () => {
    await passReview(await report(1));
    const [group] = await listReviewGroups(db as never, { companyUuid: w.companyUuid, ideaUuid });
    expect(group).toMatchObject({ missingPullRequests: [], pullRequests: [{ reviewedBy: { type: "agent", name: "Homer" } }] });
  });
});
