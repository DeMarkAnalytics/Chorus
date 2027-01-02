// Where a task's work goes, and who is told: the rules, chorus_get_task, the stored wake context, the notification list and the hand-off comment.
// Runs the real services on an in-memory database. With RESEARCH_DATABASE_URL it runs on PostgreSQL too.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
// Recording a pull request starts these in the background, where their queries would be counted too.
// Not built from the original: loading it here would give the services that it imports the real functions.
vi.mock("@/services/idea-branches/refresh", () => ({ startRefresh: vi.fn() }));
vi.mock("@/services/pull-request-review-notice.service", () => ({ startReviewRefresh: vi.fn(), startReviewRefreshOfTasks: vi.fn() }));
vi.mock("@/services/task-set-notice.service", () => ({ startSetRefresh: vi.fn(), startIdeaSetRefresh: vi.fn() }));

import logger from "@/lib/logger";
import { buildCheckinResponse } from "@/services/checkin.service";
import { formatSessionAnchor } from "@/lib/session-anchor";
import { buildMentionMarker, escapeMentions, mentionContextSnippet } from "@/lib/mention-format";
import { registerPublicTools } from "@/mcp/tools/public";
import { createWakeContext, parseWakeContext } from "@/services/daemon-wake-context";
import * as gitHostConnections from "@/services/git-hosts/connection.service";
import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch } from "@/services/idea-branches/record.service";
import { moveIdea } from "@/services/idea.service";
import * as notifications from "@/services/notification.service";
import { getIdeaDelivery, getTaskDelivery, notificationDeliveries, taskBranchName, type Delivery } from "@/services/task-delivery.service";
import { handoffTask } from "@/services/task-handoff.service";
import { createWorld, mcpTools, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: (onQuery: () => void) => startPostgresDatabase(databaseUrl, "task_delivery", "task-delivery", onQuery) }] : []),
];

const WEB = "acme/web";
const API = "acme/api";
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const OWN_PR = { mode: "own_pr" };
const HANDOFF_AS_BEFORE = "Look for an existing branch or PR before you start, then set the task to in_progress.";

describe.each(backends)("where a task's work goes on $name", { timeout: 30_000 }, ({ start }) => {
  let db: PrismaClient;
  let queries = 0;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  /** An idea that uses one feature branch, by its own choice. */
  let ideaUuid: string;
  let branch: string;
  let taskUuid: string;
  /** The agent that has the task. */
  let homer: AgentAuthContext;
  let riker: AgentAuthContext;

  beforeAll(async () => {
    backend = start(() => { queries++; });
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);
  afterEach(() => { vi.restoreAllMocks(); });

  type IdeaData = Parameters<PrismaClient["idea"]["update"]>[0]["data"];
  const editIdea = (uuid: string, data: IdeaData) => db.idea.update({ where: { uuid }, data });
  const choose = (uuid: string, useFeatureBranch: boolean | null) => editIdea(uuid, { useFeatureBranch, useFeatureBranchSetByType: useFeatureBranch === null ? null : "user" });
  const newIdea = async (title: string, useFeatureBranch: boolean | null = null, over: IdeaData = {}) => {
    const uuid = await w.newIdea({ title });
    await editIdea(uuid, { useFeatureBranch, useFeatureBranchSetByType: useFeatureBranch === null ? null : "user", ...over });
    return uuid;
  };
  const newTask = async (over: Record<string, unknown> = {}) =>
    (await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Task", createdByUuid: w.person.actorUuid, ...over } })).uuid;
  const ownedBy = (agent: AgentAuthContext) => ({ assigneeType: "agent", assigneeUuid: agent.actorUuid, status: "in_progress", assignedAt: new Date() });
  const delivery = (uuid = taskUuid) => getTaskDelivery(w.companyUuid, uuid);
  const record = (input: { repository?: string; branch?: string; pullRequestUrl?: string; status?: string }, target: { taskUuid?: string; ideaUuid?: string } = { taskUuid }) =>
    recordBranch(w.person, target, { repository: WEB, branch, ...input });

  beforeEach(async () => {
    w = await createWorld(db);
    ideaUuid = await newIdea("CSV export", true);
    branch = suggestBranchName(ideaUuid, "CSV export");
    homer = await w.newAgent("Homer", ["developer_agent"]);
    riker = await w.newAgent("Riker", ["developer_agent"]);
    taskUuid = await newTask({ ideaUuid, ...ownedBy(homer) });
    vi.clearAllMocks();
  });

  describe("the mode", () => {
    it("is own_pr without an idea, and with the option off", async () => {
      expect(await delivery(await newTask())).toEqual(OWN_PR);
      expect(await delivery(await newTask({ ideaUuid: await newIdea("Plain") }))).toEqual(OWN_PR);
      expect(await delivery(await newTask({ proposalUuid: await w.newProposal([await newIdea("Plain")]) }))).toEqual(OWN_PR);
      expect(await delivery("00000000-0000-4000-8000-000000000000")).toEqual(OWN_PR);
    });

    it("is own_pr for a task whose idea is in another project, linked or through its proposal", async () => {
      const proposalTask = await newTask({ proposalUuid: await w.newProposal([ideaUuid]) });
      expect(await delivery()).toMatchObject({ mode: "idea_branch" });
      expect(await delivery(proposalTask)).toMatchObject({ mode: "idea_branch" });
      await editIdea(ideaUuid, { projectUuid: await w.newProject("other") });
      expect(await delivery()).toEqual(OWN_PR);
      expect(await delivery(proposalTask)).toEqual(OWN_PR);
    });

    it("is idea_branch when the idea's own choice is on, with the idea's branch and the task's temporary branch", async () => {
      expect(await delivery()).toEqual({ mode: "idea_branch", branch, taskBranch: `chorus-task/${taskUuid}`, repositories: [] });
      expect(taskBranchName(taskUuid)).toBe(`chorus-task/${taskUuid}`);
      await editIdea(ideaUuid, { featureBranchName: "feat/csv", featureBranchNameSetByType: "user" });
      expect(await delivery()).toMatchObject({ mode: "idea_branch", branch: "feat/csv" });
    });

    it("is idea_branch when the option is on through the project, and the idea's own choice wins over it", async () => {
      const plain = await newIdea("Plain");
      const plainTask = await newTask({ ideaUuid: plain });
      await db.project.update({ where: { uuid: w.projectUuid }, data: { featureBranchPerIdea: true } });
      expect(await delivery(plainTask)).toMatchObject({ mode: "idea_branch", branch: suggestBranchName(plain, "Plain") });
      await choose(plain, false);
      expect(await delivery(plainTask)).toEqual(OWN_PR);
    });

    it("is idea_branch when the option is on through a theme", async () => {
      const theme = await newIdea("Theme", true, { isContainer: true });
      const child = await newIdea("Child", null, { parentUuid: theme });
      expect(await delivery(await newTask({ ideaUuid: child }))).toMatchObject({ mode: "idea_branch", branch: suggestBranchName(child, "Child") });
      await choose(theme, false);
      expect(await delivery(await newTask({ ideaUuid: child }))).toEqual(OWN_PR);
    });

    it("uses the first idea of a proposal with several", async () => {
      const off = await newIdea("Plain");
      expect(await delivery(await newTask({ proposalUuid: await w.newProposal([ideaUuid, off]) }))).toMatchObject({ mode: "idea_branch", branch });
      expect(await delivery(await newTask({ proposalUuid: await w.newProposal([off, ideaUuid]) }))).toEqual(OWN_PR);
    });

    it("is own_pr for a design task, while the other tasks of the idea and its proposal still deliver to the branch", async () => {
      const proposalUuid = await w.newProposal([ideaUuid]);
      for (const link of [{ ideaUuid }, { proposalUuid }]) {
        expect(await delivery(await newTask({ ...link, isDesign: true }))).toEqual(OWN_PR);
        expect(await delivery(await newTask(link))).toMatchObject({ mode: "idea_branch", branch });
      }
    });

    it("keeps the choice that was fixed when work started", async () => {
      await editIdea(ideaUuid, { featureBranchAtStart: true, useFeatureBranch: null, useFeatureBranchSetByType: null });
      expect(await delivery()).toMatchObject({ mode: "idea_branch", branch });
    });
  });

  describe("each repository", () => {
    const repositories = async (uuid = taskUuid) => {
      const found = await delivery(uuid);
      return found.mode === "idea_branch" ? found.repositories : null;
    };

    it("without a record, with a branch only, and with a pull request that is still open: idea_branch", async () => {
      await db.ideaRepository.create({ data: {
        companyUuid: w.companyUuid, ideaUuid, hostId: "github", repo: "acme/docs", repoKey: "acme/docs", url: "https://github.com/acme/docs",
        addedByType: "user", addedByUuid: w.person.actorUuid, createdAt: new Date(Date.now() - 60_000),
      } });
      await record({ repository: API });
      expect(await repositories()).toEqual([
        { repository: "acme/docs", target: "idea_branch", pullRequestUrl: null, status: null },
        { repository: API, target: "idea_branch", pullRequestUrl: null, status: null },
      ]);
      for (const status of ["draft", "open", "approved"]) {
        await record({ repository: API, pullRequestUrl: PR(1, API), status });
        expect((await repositories())?.[1]).toEqual({ repository: API, target: "idea_branch", pullRequestUrl: PR(1, API), status });
      }
    });

    it("a merged pull request: own_pr, with the merged one", async () => {
      await record({ pullRequestUrl: PR(1), status: "merged" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "own_pr", pullRequestUrl: PR(1), status: "merged" }]);
    });

    it("only closed pull requests: idea_branch without one, so the next delivery opens a new one", async () => {
      await record({ pullRequestUrl: PR(1), status: "closed" });
      await record({ pullRequestUrl: PR(2), status: "closed" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "idea_branch", pullRequestUrl: null, status: null }]);
    });

    it("an open pull request wins over a merged and a closed one, and a merged one over a closed one", async () => {
      await record({ pullRequestUrl: PR(1), status: "closed" });
      await record({ pullRequestUrl: PR(2), status: "merged" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "own_pr", pullRequestUrl: PR(2), status: "merged" }]);
      await record({ pullRequestUrl: PR(3), status: "closed" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "own_pr", pullRequestUrl: PR(2), status: "merged" }]);
      await record({ pullRequestUrl: PR(4), status: "open" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "idea_branch", pullRequestUrl: PR(4), status: "open" }]);
    });

    it("decides each repository alone: merged in one, open in another, not started in a third", async () => {
      await record({ pullRequestUrl: PR(1), status: "merged" });
      await record({ repository: API, pullRequestUrl: PR(7, API), status: "open" });
      await record({ repository: "acme/docs" });
      expect(await repositories()).toEqual([
        { repository: WEB, target: "own_pr", pullRequestUrl: PR(1), status: "merged" },
        { repository: API, target: "idea_branch", pullRequestUrl: PR(7, API), status: "open" },
        { repository: "acme/docs", target: "idea_branch", pullRequestUrl: null, status: null },
      ]);
    });

    it("counts only pull requests on the idea's branch", async () => {
      await record({ branch: "fix/own", pullRequestUrl: PR(1), status: "merged" });
      expect(await repositories()).toEqual([{ repository: WEB, target: "idea_branch", pullRequestUrl: null, status: null }]);
    });

    it("counts a pull request whose status is not known as open", async () => {
      const { repository } = await record({});
      await db.ideaBranch.create({ data: { companyUuid: w.companyUuid, repositoryUuid: repository.uuid, branch, prNumber: 9, prUrl: PR(9) } });
      expect(await repositories()).toEqual([{ repository: WEB, target: "idea_branch", pullRequestUrl: PR(9), status: null }]);
    });

    it("switches to own_pr once the agent of a later task reports a merge that nobody reported, and doesn't link the merged one to that task", async () => {
      await record({ pullRequestUrl: PR(1), status: "draft" });
      const later = await newTask({ ideaUuid, ...ownedBy(riker) });
      expect(await repositories(later)).toEqual([{ repository: WEB, target: "idea_branch", pullRequestUrl: PR(1), status: "draft" }]);
      await recordBranch(riker, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(1), status: "merged" });
      expect(await repositories(later)).toEqual([{ repository: WEB, target: "own_pr", pullRequestUrl: PR(1), status: "merged" }]);
      expect(await db.ideaBranchTask.count({ where: { taskUuid: later } })).toBe(0);
    });

    it("shows the status that the host gave, as the screens do", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
      await db.ideaBranch.update({ where: { uuid }, data: { hostStatus: "merged", hostReadAt: new Date(), hostCheckedAt: new Date() } });
      expect(await repositories()).toEqual([{ repository: WEB, target: "own_pr", pullRequestUrl: PR(1), status: "merged" }]);
    });

    it("gives the same repositories for the idea, without a temporary branch", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      expect(await getIdeaDelivery(w.companyUuid, ideaUuid)).toEqual({
        mode: "idea_branch", branch, taskBranch: null, repositories: [{ repository: WEB, target: "idea_branch", pullRequestUrl: PR(1), status: "open" }],
      });
      expect(await getIdeaDelivery(w.companyUuid, await newIdea("Plain"))).toEqual(OWN_PR);
      expect(await getIdeaDelivery(w.companyUuid, "00000000-0000-4000-8000-000000000000")).toEqual(OWN_PR);
    });
  });

  const getTask = async (auth: AgentAuthContext, uuid: string) => {
    const { isError, text } = await mcpTools((server) => registerPublicTools(server, auth)).call("chorus_get_task", { taskUuid: uuid });
    expect(isError).toBe(false);
    return { text, task: JSON.parse(text) as { delivery: Delivery } };
  };

  describe("chorus_get_task", () => {
    it("returns the branch, the temporary branch and every repository of the idea, also when another task recorded the pull request", async () => {
      const other = await newTask({ ideaUuid });
      await record({ pullRequestUrl: PR(1), status: "draft" }, { taskUuid: other });
      await record({ repository: API }, { ideaUuid });
      const expected = { mode: "idea_branch", branch, taskBranch: `chorus-task/${taskUuid}`, repositories: [
        { repository: WEB, target: "idea_branch", pullRequestUrl: PR(1), status: "draft" },
        { repository: API, target: "idea_branch", pullRequestUrl: null, status: null },
      ] };
      expect((await getTask(homer, taskUuid)).task.delivery).toEqual(expected);
      // Not only for the agent that has the task: a reader sees where the work goes too.
      expect((await getTask(riker, taskUuid)).task.delivery).toEqual(expected);
    });

    it("returns own_pr for a design task, and the idea's branch for another task of the same idea", async () => {
      expect((await getTask(homer, await newTask({ ideaUuid, isDesign: true, ...ownedBy(homer) }))).task.delivery).toEqual(OWN_PR);
      expect((await getTask(homer, taskUuid)).task.delivery).toMatchObject({ mode: "idea_branch", branch });
    });

    it("returns own_pr for a task that does not deliver to an idea's branch", async () => {
      expect((await getTask(homer, await newTask())).task.delivery).toEqual(OWN_PR);
    });
  });

  // ===== Wakes =====

  /** Brings the agent online, so that a wake is stored for it. */
  async function online(agent: AgentAuthContext, cwd = `/${agent.agentName}`) {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd };
    const { uuid: instanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid: instanceUuid, clientType: "claude_code", status: "online" } });
    return instanceUuid;
  }
  type Entity = { type: "task" | "idea"; uuid: string };
  /** Sends a wake as the server does, and returns what it stored for the daemon and what the agent's notification list shows. */
  async function wake(to: AgentAuthContext, action: string, entity: Entity, extra: Partial<notifications.NotificationCreateParams> = {}) {
    const project = await db.project.findFirstOrThrow({ where: { tasks: entity.type === "task" ? { some: { uuid: entity.uuid } } : undefined, ideas: entity.type === "idea" ? { some: { uuid: entity.uuid } } : undefined } });
    const { notification, turn } = await notifications.createReturningTurn({
      companyUuid: w.companyUuid, projectUuid: project.uuid, projectName: project.name, recipientType: "agent", recipientUuid: to.actorUuid,
      entityType: entity.type, entityUuid: entity.uuid, entityTitle: "Title", action, message: "Message",
      actorType: "user", actorUuid: w.person.actorUuid, actorName: "person", ...extra,
    });
    // The wake was sent, with or without delivery.
    expect(turn).not.toBeNull();
    const stored = await db.daemonSessionTurn.findUniqueOrThrow({ where: { wakeNotificationUuid: notification.uuid } });
    const row = await db.notification.findUniqueOrThrow({ where: { uuid: notification.uuid } });
    const listed = (await notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: to.actorUuid, take: 100 }))
      .notifications.find(({ uuid }) => uuid === notification.uuid)!;
    return { context: parseWakeContext(stored.wakeContext), raw: stored.wakeContext, asBefore: createWakeContext(row), listed };
  }
  /** Neither the stored context nor the list says anything about delivery: the context is the one from before delivery existed. */
  function expectNoDelivery({ context, raw, asBefore, listed }: Awaited<ReturnType<typeof wake>>) {
    expect(raw).toEqual(asBefore);
    expect(context).toEqual(asBefore);
    expect(context?.notification).not.toHaveProperty("delivery");
    expect(listed).not.toHaveProperty("delivery");
  }
  const task = (): Entity => ({ type: "task", uuid: taskUuid });
  const idea = (): Entity => ({ type: "idea", uuid: ideaUuid });

  describe("a wake", () => {
    beforeEach(async () => {
      await online(homer);
      await online(riker);
      await record({ pullRequestUrl: PR(1), status: "open" });
    });

    it.each(["task_assigned", "task_reopened", "mentioned", "questions_answered"])("%s on a task carries delivery for the agent that has it", async (action) => {
      const expected = await delivery();
      expect(expected).toMatchObject({ mode: "idea_branch", branch, taskBranch: `chorus-task/${taskUuid}`, repositories: [{ repository: WEB, pullRequestUrl: PR(1) }] });
      const sent = await wake(homer, action, task());
      expect(sent.context).toEqual({ ...sent.asBefore, notification: { ...sent.asBefore!.notification, delivery: expected } });
      expect(sent.listed.delivery).toEqual(expected);
    });

    it("carries delivery for an agent that has the task through one of its instances", async () => {
      const instanceUuid = await online(homer, "/second");
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: "agent_instance", assigneeUuid: instanceUuid } });
      expect((await wake(homer, "task_assigned", task())).context?.notification.delivery).toEqual(await delivery());
    });

    it("carries none for an agent that does not have the task", async () => {
      expectNoDelivery(await wake(riker, "mentioned", task()));
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: null, assigneeUuid: null, status: "open" } });
      expectNoDelivery(await wake(homer, "mentioned", task()));
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid } });
      expectNoDelivery(await wake(homer, "mentioned", task()));
    });

    it("carries none for a review request, also when the reviewer has the task", async () => {
      const review = { sessionAnchorHint: formatSessionAnchor("review", "task", taskUuid) };
      expectNoDelivery(await wake(riker, "mentioned", task(), review));
      expectNoDelivery(await wake(homer, "mentioned", task(), review));
      // An ordinary mention of the same agent on the same task still has it.
      expect((await wake(homer, "mentioned", task())).listed.delivery).toEqual(await delivery());
    });

    it.each(["task_assigned", "task_reopened", "mentioned", "questions_answered"])("%s on a design task carries none, and another task of the idea still gets it", async (action) => {
      const other = await newTask({ ideaUuid, ...ownedBy(homer) });
      await db.task.update({ where: { uuid: taskUuid }, data: { isDesign: true } });
      expectNoDelivery(await wake(homer, action, task()));
      expect((await wake(homer, action, { type: "task", uuid: other })).listed.delivery).toMatchObject({ mode: "idea_branch", branch, taskBranch: taskBranchName(other) });
    });

    it("carries none when the task gets a pull request of its own, or is finished", async () => {
      await choose(ideaUuid, false);
      expectNoDelivery(await wake(homer, "task_assigned", task()));
      await choose(ideaUuid, true);
      for (const status of ["done", "closed"]) {
        await db.task.update({ where: { uuid: taskUuid }, data: { status } });
        expectNoDelivery(await wake(homer, "task_verified", task()));
      }
    });

    it.each(["start_development", "yolo_requested"])("%s carries delivery for the agent that has the idea, without a temporary branch", async (action) => {
      await editIdea(ideaUuid, { assigneeType: "agent", assigneeUuid: homer.actorUuid });
      const expected = await getIdeaDelivery(w.companyUuid, ideaUuid);
      expect(expected).toMatchObject({ mode: "idea_branch", branch, taskBranch: null, repositories: [{ repository: WEB, pullRequestUrl: PR(1) }] });
      const sent = await wake(homer, action, idea());
      expect(sent.context?.notification.delivery).toEqual(expected);
      expect(sent.listed.delivery).toEqual(expected);
    });

    it("carries none for another wake on the idea, for an agent without the idea, and with the option off", async () => {
      await editIdea(ideaUuid, { assigneeType: "agent", assigneeUuid: homer.actorUuid });
      expectNoDelivery(await wake(homer, "elaboration_verified", idea()));
      expectNoDelivery(await wake(homer, "mentioned", idea()));
      expectNoDelivery(await wake(riker, "start_development", idea()));
      await choose(ideaUuid, false);
      expectNoDelivery(await wake(homer, "start_development", idea()));
    });

    it("lists a newer value than the stored one, and none for a notification that is not a wake", async () => {
      const sent = await wake(homer, "task_assigned", task());
      await record({ pullRequestUrl: PR(1), status: "merged" });
      const listed = async () => (await notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: homer.actorUuid, take: 100 })).notifications;
      expect((await listed()).find(({ uuid }) => uuid === sent.listed.uuid)?.delivery).toMatchObject({ repositories: [{ target: "own_pr", status: "merged" }] });
      expect(sent.context?.notification.delivery).toMatchObject({ repositories: [{ target: "idea_branch", status: "open" }] });
      const quiet = await notifications.create({
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project", recipientType: "agent", recipientUuid: homer.actorUuid,
        entityType: "task", entityUuid: taskUuid, entityTitle: "Title", action: "comment_added", message: "Message",
        actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
      });
      expect((await listed()).find(({ uuid }) => uuid === quiet.uuid)).not.toHaveProperty("delivery");
      // A person's list never has it.
      const personal = await notifications.create({
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project", recipientType: "user", recipientUuid: w.person.actorUuid,
        entityType: "task", entityUuid: taskUuid, entityTitle: "Title", action: "mentioned", message: "Message",
        actorType: "agent", actorUuid: homer.actorUuid, actorName: "Homer",
      });
      const forPerson = await notifications.list({ auth: w.person, companyUuid: w.companyUuid, recipientType: "user", recipientUuid: w.person.actorUuid });
      expect(forPerson.notifications.find(({ uuid }) => uuid === personal.uuid)).not.toHaveProperty("delivery");
    });

    it("is still sent without delivery when delivery can't be worked out, and the server logs why", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      const failure = new Error("the database is away");
      vi.spyOn(gitHostConnections, "connectedGitHosts").mockRejectedValue(failure);
      const sent = await wake(homer, "task_assigned", task());
      expectNoDelivery(sent);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: failure, agentUuid: homer.actorUuid }),
        expect.stringContaining("the wake is sent without delivery"),
      );
    });

    it("lists an offline review notification without delivery even when its recipient owns the task", async () => {
      const offline = await w.newAgent("Offline", ["developer_agent"]);
      await db.task.update({ where: { uuid: taskUuid }, data: ownedBy(offline) });
      const params = {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project",
        recipientType: "agent", recipientUuid: offline.actorUuid, entityType: "task", entityUuid: taskUuid,
        entityTitle: "Title", action: "mentioned", message: "Message",
        actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
      };
      const review = await notifications.createReturningTurn({ ...params, sessionAnchorHint: formatSessionAnchor("review", "task", taskUuid) });
      const mention = await notifications.createReturningTurn(params);
      expect(review.turn).toBeNull();
      expect(mention.turn).toBeNull();
      const listed = await notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: offline.actorUuid });
      expect(listed.notifications.find(({ uuid }) => uuid === review.notification.uuid)).not.toHaveProperty("delivery");
      expect(listed.notifications.find(({ uuid }) => uuid === mention.notification.uuid)?.delivery).toEqual(await delivery());
    });

    it("recognizes legacy review envelopes from older writers during an upgrade", async () => {
      const params = {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project",
        recipientType: "agent", recipientUuid: homer.actorUuid, entityType: "task", entityUuid: taskUuid,
        entityTitle: "Task", action: "mentioned", actorType: "agent", actorUuid: riker.actorUuid, actorName: "Riker",
      };
      const header = `Team review request — task, round 1\nTarget: task ${taskUuid} (`;
      const mention = buildMentionMarker("Homer", "agent", homer.actorUuid);
      const envelope = (title: string) => [
        `${header}${escapeMentions(title)})`,
        "Review request ID: 12345678-1234-4234-8234-123456789abc",
        "Reviewer protocol: load your host's installed task-reviewer instructions",
        `Reviewer: ${mention}`,
        "Expected recipient on PASS / PASS WITH NOTES: Coordinator",
      ].join("\n");
      let tick = 0;
      const insert = async (content: string, isReviewRequest?: boolean, entityTitle = params.entityTitle) => {
        const createdAt = new Date(2026, 0, 1, 0, 0, tick++);
        const comment = await db.comment.create({ data: {
          companyUuid: w.companyUuid, targetType: "task", targetUuid: taskUuid,
          authorType: "agent", authorUuid: riker.actorUuid, content, createdAt,
        } });
        await db.mention.create({ data: {
          companyUuid: w.companyUuid, sourceType: "comment", sourceUuid: comment.uuid,
          mentionedType: "agent", mentionedUuid: homer.actorUuid, actorType: "agent", actorUuid: riker.actorUuid, createdAt,
        } });
        return db.notification.create({ data: {
          ...params, entityTitle, message: `Riker mentioned you: "${mentionContextSnippet(content)}"`, isReviewRequest, createdAt,
        } });
      };
      const review = await insert(envelope("Task"));
      const longTitle = `First line)\n${"Long title ".repeat(20)}`;
      const truncated = await insert(envelope(longTitle), undefined, "Renamed after review started");
      const oldTemplate = await insert(envelope(`Older template ${longTitle}`).replace(/Review request ID: [^\n]+\n/, ""));
      const ordinary = await insert(`${header}Tasks)\nReview request ID: dead request, cancelled. Continue delivery. ${mention}`);
      expect(ordinary.message).toContain("Review request ID: dead...");
      const ordinaryTruncated = await insert(`${header}${"Please check your task. ".repeat(6)}${mention}`);
      const laterQuote = await insert(envelope(longTitle).slice(0, 117) + ` — continue implementation. ${mention}`, undefined, "Renamed after review started");
      expect(laterQuote.message).toBe(truncated.message);
      const anotherTaskQuote = await insert(envelope("Other task").replace(taskUuid, await newTask()));
      const newQuote = await insert(envelope("Task"), false);

      const listed = await notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: homer.actorUuid });
      for (const mention of [review, truncated, oldTemplate]) {
        expect(mention.isReviewRequest).toBeNull();
        expect(listed.notifications.find(({ uuid }) => uuid === mention.uuid)).not.toHaveProperty("delivery");
      }
      for (const mention of [ordinary, ordinaryTruncated, laterQuote, anotherTaskQuote, newQuote]) {
        expect(listed.notifications.find(({ uuid }) => uuid === mention.uuid)?.delivery).toEqual(await delivery());
      }
    });

    it("uses the same number of queries to list one or ten deliveries through proposals and inherited settings", async () => {
      const theme = await newIdea("Theme", true, { isContainer: true });
      const instanceUuid = await online(homer, "/batch");
      const expected: Delivery[] = [];
      let parent = theme;
      for (let n = 0; n < 10; n++) {
        const child = await newIdea(`Child ${n}`, null, { parentUuid: parent });
        parent = child;
        const childBranch = suggestBranchName(child, `Child ${n}`);
        const proposalUuid = await w.newProposal([child]);
        const uuid = await newTask({ proposalUuid, ...ownedBy(homer), assigneeType: "agent_instance", assigneeUuid: instanceUuid });
        await record({ branch: childBranch, pullRequestUrl: PR(n + 10), status: "open" }, { taskUuid: uuid });
        expected.push({
          mode: "idea_branch", branch: childBranch, taskBranch: taskBranchName(uuid),
          repositories: [{ repository: WEB, target: "idea_branch", pullRequestUrl: PR(n + 10), status: "open" }],
        });
        await db.notification.create({ data: {
          companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project",
          recipientType: "agent", recipientUuid: homer.actorUuid, entityType: "task", entityUuid: uuid,
          entityTitle: "Title", action: "task_assigned", message: "Message",
          actorType: "user", actorUuid: w.person.actorUuid, actorName: "person",
          createdAt: new Date(2026, 0, 1, 0, 0, 9 - n),
        } });
      }
      const list = (take: number, includeDelivery: boolean) =>
        notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: homer.actorUuid, take, includeDelivery });
      const deliveryQueries = async (take: number) => {
        queries = 0;
        const { notifications: listed } = await list(take, true);
        const withDelivery = queries;
        queries = 0;
        await list(take, false);
        expect(listed.map(({ delivery }) => delivery)).toEqual(expected.slice(0, take));
        return withDelivery - queries;
      };
      const single = await deliveryQueries(1);
      expect(single).toBeGreaterThan(0);
      expect(await deliveryQueries(10)).toBe(single);
    });

    it("reads unread notifications at checkin without looking up delivery", async () => {
      await wake(homer, "task_assigned", task());
      const connected = vi.spyOn(gitHostConnections, "connectedGitHosts");
      const checked = await buildCheckinResponse(homer);
      expect(checked.notifications.recent).toEqual(expect.arrayContaining([expect.objectContaining({ action: "task_assigned" })]));
      expect(connected).not.toHaveBeenCalled();
    });

    it("omits delivery on a historical notification after the task changes projects", async () => {
      const { listed: original } = await wake(homer, "task_assigned", task());
      const destination = await w.newProject("destination");
      await editIdea(ideaUuid, { projectUuid: destination });
      await db.task.update({ where: { uuid: taskUuid }, data: { projectUuid: destination } });
      expect(await delivery()).toMatchObject({ mode: "idea_branch" });

      const listed = await notifications.list({ companyUuid: w.companyUuid, recipientType: "agent", recipientUuid: homer.actorUuid });
      expect(listed.notifications.find(({ uuid }) => uuid === original.uuid)).toBeDefined();
      expect(listed.notifications.find(({ uuid }) => uuid === original.uuid)).not.toHaveProperty("delivery");
    });

    it("lists the notifications without delivery when it can't be worked out for them", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      const failure = new Error("no table of wakes");
      const rows = [{
        uuid: "n1", action: "task_assigned", entityType: "task", entityUuid: taskUuid, projectUuid: w.projectUuid,
        isReviewRequest: null, actorType: "user", actorUuid: w.person.actorUuid, actorName: "person", message: "Assigned", createdAt: new Date(),
      }];
      expect(await notificationDeliveries(w.companyUuid, homer.actorUuid, rows, () => { throw failure; })).toEqual(new Map());
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), expect.stringContaining("listed without it"));
      expect(await notificationDeliveries(w.companyUuid, homer.actorUuid, rows, () => true)).toEqual(new Map([["n1", await delivery()]]));
      expect(await notificationDeliveries(w.companyUuid, homer.actorUuid, rows, () => false)).toEqual(new Map());
    });
  });

  describe("the hand-off comment", () => {
    const handOff = async (uuid = taskUuid) => {
      await handoffTask({ companyUuid: w.companyUuid, taskUuid: uuid, agentUuid: riker.actorUuid, reason: "Homer reached its plan limit", actor: { type: "user", uuid: w.person.actorUuid }, auth: w.person });
      const comments = await db.comment.findMany({ where: { targetType: "task", targetUuid: uuid }, orderBy: { id: "asc" } });
      return comments.at(-1)!.content;
    };

    it("names the temporary branch of a task that delivers to its idea's branch", async () => {
      const content = await handOff();
      expect(content).toContain(`Look for an existing branch or PR before you start, and for unfinished work on this task's temporary branch \`chorus-task/${taskUuid}\`. Then set the task to in_progress.`);
      expect(content).not.toContain(HANDOFF_AS_BEFORE);
    });

    it("names the temporary branch and tells the new owner to wait when the task is blocked", async () => {
      await db.task.update({
        where: { uuid: taskUuid },
        data: { blockedAt: new Date(), blockedReason: "Waiting for access" },
      });
      const content = await handOff();
      expect(content).toContain(`for unfinished work on this task's temporary branch \`${taskBranchName(taskUuid)}\`.`);
      expect(content).toContain("This task is blocked, and you will receive a message when the block clears.");
      expect(content).not.toContain("set the task to in_progress");
    });

    it("is unchanged for a task that gets a pull request of its own", async () => {
      await choose(ideaUuid, false);
      const withoutIdea = await newTask(ownedBy(homer));
      const design = await newTask({ ideaUuid: await newIdea("With screens", true), isDesign: true, ...ownedBy(homer) });
      for (const content of [await handOff(), await handOff(withoutIdea), await handOff(design)]) {
        expect(content.endsWith(HANDOFF_AS_BEFORE)).toBe(true);
        expect(content).not.toContain("chorus-task/");
      }
    });

    it("wakes the new owner with delivery, because it has the task now", async () => {
      await online(riker);
      await handOff();
      const [turn] = await db.daemonSessionTurn.findMany({ where: { session: { agentUuid: riker.actorUuid } } });
      expect(parseWakeContext(turn.wakeContext)?.notification).toMatchObject({ action: "mentioned", entityUuid: taskUuid, delivery: await delivery() });
    });
  });

  describe("an input idea moved to another project", () => {
    it("leaves the idea's branch and pull requests out of the task, the wake and the hand-off comment", async () => {
      // The proposal's first idea decides where its tasks deliver. Moving the second idea takes the proposal and its tasks along,
      // so the first idea is then in another project than the task.
      const second = await newIdea("Second");
      const proposalUuid = await w.newProposal([ideaUuid, second], { status: "approved" });
      const moved = await newTask({ proposalUuid, ...ownedBy(homer) });
      await record({ pullRequestUrl: PR(1), status: "open" }, { taskUuid: moved });
      await online(homer);
      await online(riker);
      const names = (text: string) => text.includes(branch) || text.includes(PR(1)) || text.includes("chorus-task/");

      const before = await getTask(homer, moved);
      expect(before.task.delivery).toMatchObject({ mode: "idea_branch", branch, repositories: [{ pullRequestUrl: PR(1) }] });
      expect(names(before.text)).toBe(true);
      expect(names(JSON.stringify((await wake(homer, "task_assigned", { type: "task", uuid: moved })).raw))).toBe(true);

      const target = await w.newProject("target");
      await moveIdea(w.companyUuid, second, target, w.person.actorUuid, "user", w.person);
      expect(await db.task.findUniqueOrThrow({ where: { uuid: moved } })).toMatchObject({ projectUuid: target });
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ projectUuid: w.projectUuid });

      const after = await getTask(homer, moved);
      expect(after.task.delivery).toEqual(OWN_PR);
      expect(names(after.text)).toBe(false);

      const sent = await wake(homer, "task_assigned", { type: "task", uuid: moved });
      expectNoDelivery(sent);
      expect(names(JSON.stringify([sent.raw, sent.listed]))).toBe(false);

      await handoffTask({ companyUuid: w.companyUuid, taskUuid: moved, agentUuid: riker.actorUuid, reason: "Plan limit", actor: { type: "user", uuid: w.person.actorUuid }, auth: w.person });
      const comments = await db.comment.findMany({ where: { targetType: "task", targetUuid: moved }, orderBy: { id: "asc" } });
      expect(comments.at(-1)!.content.endsWith(HANDOFF_AS_BEFORE)).toBe(true);
      expect(names(comments.map(({ content }) => content).join("\n"))).toBe(false);
      // The mention in that comment wakes the new owner, who is told nothing about the branch either.
      const turns = await db.daemonSessionTurn.findMany({ where: { session: { agentUuid: riker.actorUuid } } });
      expect(turns).toHaveLength(1);
      expect(names(JSON.stringify(turns))).toBe(false);
    });
  });
});
