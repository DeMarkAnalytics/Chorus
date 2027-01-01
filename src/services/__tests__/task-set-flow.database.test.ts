// Sets of tasks from the proposal to the second pull request, in one run: the tools that agents call, the actions behind a person's
// buttons, a test Git host, and the timer that reads pull requests. Each part has its own test file; this one checks that they fit.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import { createTranslator } from "next-intl";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import en from "../../../messages/en.json";
import type { GitHostProvider, PullRequestStatus } from "../git-hosts/provider";
import { callRoute, createWorld, mcpTools, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "tasks") => createTranslator({ locale: "en", messages: en, namespace }) }));

// A tool answers before the pull request is read and before the idea's owner is told: no tool waits for those. Here each of these
// starts runs the same function and is remembered, so the test can wait for what a call started, and a failure in it fails the test.
const started = vi.hoisted(() => ({ work: [] as Promise<unknown>[] }));
vi.mock("@/services/idea-branches/refresh", async (original) => {
  const real = await original<typeof import("@/services/idea-branches/refresh")>();
  return {
    ...real,
    startRefresh: (companyUuid: string, branchUuids: string[]) => { started.work.push(real.refreshBranches(companyUuid, branchUuids)); },
    startIdeaRefresh: (companyUuid: string, ideaUuid: string) => { started.work.push(real.refreshIdeaBranches(companyUuid, ideaUuid)); },
  };
});
vi.mock("@/services/task-set-notice.service", async (original) => {
  const real = await original<typeof import("@/services/task-set-notice.service")>();
  return {
    ...real,
    startSetRefresh: (proposalUuid: string) => { started.work.push(real.refreshSets(proposalUuid)); },
    startIdeaSetRefresh: (companyUuid: string, ideaUuid: string) => { started.work.push(real.refreshSetsOfIdea(companyUuid, ideaUuid)); },
  };
});

vi.mock("@/services/pull-request-review-notice.service", async (original) => {
  const real = await original<typeof import("@/services/pull-request-review-notice.service")>();
  return {
    ...real,
    startReviewRefresh: (...input: Parameters<typeof real.startReviewRefresh>) => { started.work.push(real.refreshReviewState(...input)); },
    startReviewRefreshOfTasks: (...input: Parameters<typeof real.startReviewRefreshOfTasks>) => { started.work.push(real.refreshReviewsOfTasks(...input)); },
  };
});

import { GET as getIdeaSets } from "@/app/api/ideas/[uuid]/task-sets/route";
import { GET as getTaskSet } from "@/app/api/tasks/[uuid]/task-set/route";
import { approveProposalAction } from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import { verifyTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { markCriteriaAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { setBranchName, suggestBranchName } from "@/services/idea-branches/branch-name";
import { listIdeaBranches } from "@/services/idea-branches/view.service";
import { taskBranchName, wakeDelivery } from "@/services/task-delivery.service";
import type { IdeaTaskSets } from "@/services/task-set-view.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `task-set-flow-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1" },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set_flow", APP), embedded: "" }] : []),
];

// Two repositories on the test host. The first set changes both, so the second set waits for a pull request in each.
const PARSER = "acme/parser";
const CLI = "acme/cli";
const link = (repo: string) => `https://forge.test/${repo}`;
const PR = (repo: string, number: number) => `${link(repo)}/pull/${number}`;
const TITLE = "Read CSV files";
/** How the request for the final review of a branch starts. */
const ASKED = "Every task on branch ";
const LONG_TEXT = "The parser is published as a package, and the command line tool then reads files with it. ".repeat(3);
const [BUILD, PUBLISH, USE] = ["Build the parser", "Publish the package", "Read files in the tool"];

const MERGED = (repo: string, number: number) => `PR [${repo}#${number}](${PR(repo, number)}) changed:\n- Merged\n\nNext: finish what is left of the work.`;
const CAN_START = [
  'Set 2 "Tool" can start: every task in the earlier sets is finished and the recorded PRs are merged.',
  "Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.",
].join("\n");

describe.each(backends)("sets from the proposal to the second pull request on $name", { timeout: 60_000 }, ({ start, embedded }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let removeHost: () => void;

  // The test host: the pull requests that exist on it, by link, with the branch each was opened from. `asked` counts its reads,
  // and while it is `down` it answers none of them in time.
  const host = { pullRequests: new Map<string, { status: PullRequestStatus; branch: string }>(), asked: 0, down: false };
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: (input) => {
      const [, repo] = /^(?:https:\/\/)?forge\.test\/([\w-]+\/[\w-]+)$/.exec(input.trim()) ?? [];
      return repo ? { repo, url: link(repo) } : null;
    },
    parsePullRequestUrl: (url) => {
      const [, repo, number] = /^https:\/\/forge\.test\/([\w-]+\/[\w-]+)\/pull\/(\d+)$/.exec(url) ?? [];
      return repo ? { repo, number: Number(number), url } : null;
    },
    branchUrl: (repo, name) => `${link(repo)}/tree/${name}`,
    validateToken: () => ({ ok: true }),
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async (_context, refs) => {
      host.asked += 1;
      return refs.map(({ repo, number }) => {
        if (host.down) return { ok: false as const, code: "timeout" as const, message: "The host did not answer in time" };
        const found = host.pullRequests.get(PR(repo, number));
        if (!found) return { ok: false as const, code: "no_access" as const, message: "No such pull request" };
        const { status, branch } = found;
        return {
          ok: true as const, status, headBranch: branch, headSha: "abc", additions: 1, deletions: 2, changedFiles: 3,
          mergedAt: status === "merged" ? new Date() : null, canMerge: status === "open",
          hasConflict: false, changesRequested: false, approvedSha: null, reviews: [],
        };
      });
    },
  };

  beforeAll(async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", embedded);
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    backend = start();
    ({ db } = await backend);
    state.db = db;
    if (databaseUrl) {
      // The timer's lock counts per database, so other test runs on this server don't hold it.
      const [{ name }] = await db.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
      state.lockUrl = Object.assign(new URL(databaseUrl), { pathname: `/${name}` }).href;
    }
    refresh = await import("../idea-branches/refresh");
    connections = await import("../git-hosts/connection.service");
    removeHost = (await import("../git-hosts/registry")).registerGitHostForTests(forge);
  }, 60_000);
  afterAll(async () => {
    removeHost?.();
    vi.unstubAllEnvs();
    await (await backend?.catch(() => undefined))?.stop();
  }, 60_000);

  /** Waits for everything that a call started in the background, and for what that started in turn. */
  async function settled() {
    while (started.work.length) await Promise.all(started.work.splice(0));
  }

  beforeEach(async () => {
    // A tick looks at the sets and connections of every company, so nothing of the test before may be left.
    await db.taskSet.deleteMany();
    await db.gitHostConnection.deleteMany();
    await db.gitHostEnvironmentState.deleteMany();
    w = await createWorld(db);
    Object.assign(host, { pullRequests: new Map(), asked: 0, down: false });
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await settled();
    vi.restoreAllMocks();
  });

  type Tools = ReturnType<typeof mcpTools>;
  /** A tool call that has to succeed. Returns what the tool said, without a note after the JSON. */
  async function call<T = Record<string, unknown>>(tools: Tools, name: string, input: Record<string, unknown>): Promise<T> {
    const { isError, text } = await tools.call(name, input);
    if (isError) throw new Error(`${name} was refused: ${text}`);
    await settled();
    return JSON.parse(text.split("\nNote:")[0]) as T;
  }
  /** A tool call that has to be refused. Returns the refusal's text. */
  async function refused(tools: Tools, name: string, input: Record<string, unknown>): Promise<string> {
    const { isError, text } = await tools.call(name, input);
    expect(isError, `${name} should be refused, but said: ${text}`).toBe(true);
    await settled();
    return text;
  }

  interface Refusal { code: string; set: { position: number; title: string }; tasks: { title: string }[]; pullRequests: { repository: string; number: number; status: string }[] }
  type Delivery = { mode: string; branch?: string; taskBranch?: string; repositories?: { repository: string; target: string; pullRequestUrl: string | null; status: string | null }[]; taskSet?: unknown };
  type TaskOut = { uuid: string; status: string; delivery: Delivery };
  type Listed = { tasks: { title: string }[] };

  /**
   * A proposal for an idea with two repositories, written by the agent that owns the idea and approved by a person. Its three tasks
   * depend on each other in order. With sets, the first two are set 1 "Package" and the third is set 2 "Tool".
   */
  async function plan({ ownBranch = true, withSets = true } = {}) {
    const lisa = await w.newAgent("Lisa", ["pm_agent"]);
    const homer = await w.newAgent("Homer", ["developer_agent"]);
    const ideaUuid = await w.newIdea({ title: TITLE, includesUi: false, includesUiSetByType: "user" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: ownBranch, assigneeType: "agent", assigneeUuid: lisa.actorUuid } });
    // Lisa's daemon is online, so a wake is stored for her.
    const place = { companyUuid: w.companyUuid, agentUuid: lisa.actorUuid, host: "host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });

    const pm = mcpTools((server) => { registerPmTools(server, lisa); registerPublicTools(server, lisa); });
    const dev = mcpTools((server) => { registerDeveloperTools(server, homer); registerPublicTools(server, homer); });

    const { uuid: proposalUuid } = await call<{ uuid: string }>(pm, "chorus_pm_create_proposal", {
      projectUuid: w.projectUuid, title: TITLE, description: "Publish the parser, then use it.", inputType: "idea", inputUuids: [ideaUuid],
      repositories: [link(PARSER), link(CLI)],
    });
    await call(pm, "chorus_pm_add_document_draft", { proposalUuid, type: "tech_design", title: "Tech design", content: LONG_TEXT });
    const drafts: string[] = [];
    for (const title of [BUILD, PUBLISH, USE]) {
      const { draftUuid } = await call<{ draftUuid: string }>(pm, "chorus_pm_add_task_draft", {
        proposalUuid, title, description: "As the tech design says.", kind: "implementation", priority: "medium", storyPoints: 1,
        acceptanceCriteriaItems: [{ description: "It works" }], dependsOnDraftUuids: drafts.slice(-1),
      });
      drafts.push(draftUuid);
    }
    if (withSets) {
      await call(pm, "chorus_pm_set_task_sets", { proposalUuid, sets: [
        { title: "Package", taskDraftUuids: drafts.slice(0, 2) },
        { title: "Tool", reason: "Needs the published package", taskDraftUuids: drafts.slice(2) },
      ] });
    }
    const checked = await call<{ valid: boolean; issues: { id: string; level: string }[] }>(pm, "chorus_pm_validate_proposal", { proposalUuid });
    expect(checked.valid).toBe(true);
    await call(pm, "chorus_pm_submit_proposal", { proposalUuid });
    state.auth = w.person;
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    await settled();

    const rows = await db.task.findMany({ where: { proposalUuid }, select: { uuid: true, title: true, taskSetUuid: true } });
    const task = (title: string) => rows.find((row) => row.title === title)!;
    for (const { uuid } of rows) await call(pm, "chorus_pm_assign_task", { taskUuid: uuid, agentUuid: homer.actorUuid });
    const branch = suggestBranchName(ideaUuid, TITLE);

    /** Homer opens a pull request on the host and records it for his task. */
    const open = async (taskUuid: string, repo: string, number: number, from = branch) => {
      host.pullRequests.set(PR(repo, number), { status: "open", branch: from });
      return call(dev, "chorus_record_branch", { taskUuid, repository: link(repo), branch: from, pullRequestUrl: PR(repo, number), status: "open" });
    };
    /** Homer delivers a task that he has started, and the person checks its criterion and verifies it. */
    const finish = async (taskUuid: string) => {
      await call(dev, "chorus_submit_for_verify", { taskUuid, summary: "Done as planned" });
      const [criterion] = await db.acceptanceCriterion.findMany({ where: { taskUuid }, select: { uuid: true } });
      expect(await markCriteriaAction(taskUuid, [{ uuid: criterion.uuid, status: "passed" }])).toMatchObject({ success: true });
      expect(await verifyTaskAction(taskUuid)).toEqual({ success: true });
      await settled();
    };
    const startTask = (taskUuid: string) => call<{ status: string }>(dev, "chorus_update_task", { taskUuid, status: "in_progress" });
    /** Why Homer can't start the task: the refusal of a set that waits. */
    const setRefusal = async (taskUuid: string) => {
      const { error } = JSON.parse(await refused(dev, "chorus_update_task", { taskUuid, status: "in_progress" })) as { error: Refusal };
      return {
        code: error.code, set: `${error.set.position} ${error.set.title}`, tasks: error.tasks.map(({ title }) => title),
        pullRequests: error.pullRequests.map(({ repository, number, status }) => `${repository}#${number} ${status}`),
      };
    };
    const deliveryOf = async (taskUuid: string) => (await call<TaskOut>(dev, "chorus_get_task", { taskUuid })).delivery;
    const canStartNow = async () => (await call<Listed>(dev, "chorus_get_unblocked_tasks", { projectUuid: w.projectUuid })).tasks.map(({ title }) => title);
    /** The sets as the idea's page gets them, for the person. */
    const shownSets = async () => {
      const { status, body } = await callRoute(getIdeaSets, { uuid: ideaUuid }, undefined, "GET");
      expect(status).toBe(200);
      return (body.data as IdeaTaskSets).sets;
    };
    /** One pass of the timer that reads pull requests and looks at the sets that wait. */
    const tick = async () => {
      expect(await refresh.runPullRequestRefresh()).toBe(true);
      await settled();
    };
    /** What Chorus told the idea's owner about the sets: the notifications, the comments on the idea, and the wakes. */
    const told = async () => {
      const notices = await db.notification.findMany({
        where: { companyUuid: w.companyUuid, entityType: "idea", entityUuid: ideaUuid, actorType: "system", NOT: { message: { startsWith: ASKED } } }, orderBy: { id: "asc" },
      });
      const comments = await db.comment.findMany({
        where: { companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, authorType: "system", NOT: { content: { startsWith: ASKED } } }, orderBy: { id: "asc" },
      });
      const wakes = await db.daemonSessionTurn.findMany({ where: { session: { companyUuid: w.companyUuid }, wakeNotificationUuid: { in: notices.map(({ uuid }) => uuid) } } });
      return { notices: notices.map(({ recipientUuid, action, message }) => ({ recipientUuid, action, message })), comments: comments.map(({ content }) => content), wakes: wakes.length };
    };
    /** The branches whose final review Chorus asked the idea's agent for, in order. */
    const askedToReview = async () => {
      const asked = await db.notification.findMany({ where: { companyUuid: w.companyUuid, recipientUuid: lisa.actorUuid, message: { startsWith: ASKED } }, orderBy: { id: "asc" } });
      return asked.map(({ message }) => message.split("`")[1]);
    };
    return {
      lisa, homer, pm, dev, ideaUuid, proposalUuid, branch, issues: checked.issues.map(({ id }) => id),
      build: task(BUILD), publish: task(PUBLISH), use: task(USE),
      open, finish, startTask, setRefusal, deliveryOf, canStartNow, shownSets, tick, told, askedToReview,
    };
  }

  /**
   * The whole way with sets. `connected`: Chorus reads the pull requests from the Git host, so only the host's status counts.
   * Without a connection the agent's reports count, and the idea's page says who reported each status.
   * `lastMergeSeenBy`: what makes Chorus read the host after the second merge, the timer or the agent that records the merge.
   */
  async function wholeFlow({ connected, lastMergeSeenBy = "timer" }: { connected: boolean; lastMergeSeenBy?: "timer" | "record" }) {
    if (connected) await connections.setGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, "forge", { token: "secret-token" }, new AbortController().signal);
    const flow = await plan();
    const { homer, lisa, pm, dev, ideaUuid, proposalUuid, branch, build, publish, use } = flow;
    const setBranch = setBranchName(branch, 2);
    expect(setBranch).toBe(`${branch}-set-2`);

    // ----- The approved proposal has two sets, and its idea has both repositories.
    const proposal = await call<{ taskSets: { position: number; title: string; status: string; taskUuids: string[] }[] }>(pm, "chorus_get_proposal", { proposalUuid });
    expect(proposal.taskSets.map(({ position, title, status, taskUuids }) => ({ position, title, status, taskUuids: [...taskUuids].sort() }))).toEqual([
      { position: 1, title: "Package", status: "active", taskUuids: [build.uuid, publish.uuid].sort() },
      { position: 2, title: "Tool", status: "active", taskUuids: [use.uuid] },
    ]);
    expect((await listIdeaBranches(w.companyUuid, ideaUuid)).map(({ hostId, repo, branches }) => [hostId, repo, branches.length])).toEqual([["forge", PARSER, 0], ["forge", CLI, 0]]);
    expect((await flow.shownSets()).map(({ position, state }) => [position, state])).toEqual([[1, "can_start"], [2, "waiting"]]);

    // ----- Set 2 is refused while the tasks of set 1 are open. Its task is told where it will go, and that it waits.
    expect(await flow.canStartNow()).toEqual([BUILD]);
    expect(await flow.setRefusal(use.uuid)).toEqual({ code: "TASK_SET_WAITING", set: "2 Tool", tasks: [BUILD, PUBLISH], pullRequests: [] });
    expect(await flow.deliveryOf(use.uuid)).toMatchObject({ mode: "idea_branch", branch: setBranch, taskSet: { position: 2, title: "Tool", waiting: true } });

    // ----- Set 1 is built on the idea's branch, with a pull request in each repository.
    await flow.startTask(build.uuid);
    expect(await flow.deliveryOf(build.uuid)).toEqual({
      mode: "idea_branch", branch, taskBranch: taskBranchName(build.uuid), taskSet: { position: 1, title: "Package", waiting: false },
      repositories: [PARSER, CLI].map((repository) => ({ repository, target: "idea_branch", pullRequestUrl: null, status: null })),
    });
    await flow.open(build.uuid, PARSER, 1);
    await flow.finish(build.uuid);
    await flow.startTask(publish.uuid);
    await flow.open(publish.uuid, CLI, 4);
    await flow.finish(publish.uuid);
    expect(host.asked > 0).toBe(connected);

    // ----- Every task of set 1 is done, and set 2 is still refused: it waits for both pull requests.
    expect((await flow.shownSets()).map(({ state, taskCount }) => [state, taskCount.finished])).toEqual([["in_progress", 2], ["waiting", 0]]);
    expect(await flow.setRefusal(use.uuid)).toEqual({ code: "TASK_SET_WAITING", set: "2 Tool", tasks: [], pullRequests: [`${PARSER}#1 open`, `${CLI}#4 open`] });
    expect(await flow.canStartNow()).toEqual([]);
    await flow.tick();
    expect(await flow.told()).toEqual({ notices: [], comments: [], wakes: 0 });
    expect(await flow.askedToReview()).toEqual([branch]);

    /**
     * The pull request is merged on the host. With a connection Chorus reads that, in the next pass of the timer or because Homer
     * records the merge. Without a connection Homer's report is all there is.
     */
    const merge = async (taskUuid: string, repo: string, number: number, from = branch, seenBy: "timer" | "record" = "timer") => {
      host.pullRequests.get(PR(repo, number))!.status = "merged";
      if (connected && seenBy === "timer") await flow.tick();
      else await call(dev, "chorus_record_branch", { taskUuid, repository: link(repo), branch: from, status: "merged" });
    };

    // ----- Only one pull request merges: set 2 is still refused, and nobody is told anything.
    if (connected) {
      // A report can't stand in for the host, also while the host doesn't answer for a moment: Homer says that the other pull
      // request is merged too, the read after his report fails, and the set keeps waiting for both.
      host.down = true;
      await call(dev, "chorus_record_branch", { taskUuid: publish.uuid, repository: link(CLI), branch, status: "merged" });
      expect((await flow.setRefusal(use.uuid)).pullRequests).toEqual([`${PARSER}#1 open`, `${CLI}#4 open`]);
      host.down = false;
    }
    await merge(build.uuid, PARSER, 1);
    expect(await flow.setRefusal(use.uuid)).toEqual({ code: "TASK_SET_WAITING", set: "2 Tool", tasks: [], pullRequests: [`${CLI}#4 open`] });
    expect(await flow.canStartNow()).toEqual([]);
    expect(await flow.deliveryOf(use.uuid)).toMatchObject({ taskSet: { waiting: true } });
    const [, waiting] = await flow.shownSets();
    expect(waiting).toMatchObject({ state: "waiting", waitingFor: { tasks: [], pullRequests: [{ repository: CLI, pullRequest: { number: 4 }, setPosition: 1, closed: false }] } });
    expect(await flow.told()).toEqual({ notices: [], comments: [], wakes: 0 });
    if (!connected) {
      // Chorus can't read the host, so the idea's page says who reported the status that the set waits for.
      const [awaited] = waiting.waitingFor.pullRequests;
      expect(awaited).toMatchObject({ status: { status: "open", source: "report", problem: "not_connected", by: { type: "agent", uuid: homer.actorUuid, name: "Homer" } } });
      expect("status" in awaited && awaited.status.at).toEqual(expect.any(String));
    }

    // ----- The second pull request merges: set 2 can start, and the idea's owner is told once.
    await merge(publish.uuid, CLI, 4, branch, lastMergeSeenBy);
    const once = { notices: [{ recipientUuid: lisa.actorUuid, action: "mentioned", message: CAN_START }], comments: [CAN_START], wakes: 1 };
    expect(await flow.told()).toEqual(once);
    expect(await flow.shownSets()).toMatchObject([
      { position: 1, state: "done", isMerged: true },
      { position: 2, state: "can_start", earlierFinished: true, allowed: null, waitingFor: { tasks: [], pullRequests: [] } },
    ]);
    // Later passes of the timer, and one more report of the same status, say nothing again.
    await flow.tick();
    await flow.tick();
    if (!connected) await call(dev, "chorus_record_branch", { taskUuid: publish.uuid, repository: link(CLI), branch, status: "merged" });
    expect(await flow.told()).toEqual(once);

    // Who or what said that the pull requests are merged, as "Branches and PRs" shows it.
    const sources = (await listIdeaBranches(w.companyUuid, ideaUuid)).flatMap(({ repo, branches }) => branches.map(({ status }) => ({ repo, status: status.status, source: status.source, by: status.by?.name ?? null })));
    expect(sources).toEqual([PARSER, CLI].map((repo) => ({ repo, status: "merged", source: connected ? "host" : "report", by: connected ? null : "Homer" })));
    if (!connected) expect(host.asked).toBe(0);

    // ----- A task of set 2 starts on the new branch, with no pull request there yet.
    expect(await flow.canStartNow()).toEqual([USE]);
    const onNewBranch = {
      mode: "idea_branch", branch: setBranch, taskBranch: taskBranchName(use.uuid), taskSet: { position: 2, title: "Tool", waiting: false },
      repositories: [PARSER, CLI].map((repository) => ({ repository, target: "idea_branch", pullRequestUrl: null, status: null })),
    };
    expect(await flow.deliveryOf(use.uuid)).toEqual(onNewBranch);
    // The wake that tells Homer to work on the task names the same branch.
    expect(await wakeDelivery(w.companyUuid, homer.actorUuid, { action: "task_assigned", entityType: "task", entityUuid: use.uuid, projectUuid: w.projectUuid })).toEqual(onNewBranch);
    expect(await flow.startTask(use.uuid)).toMatchObject({ status: "in_progress" });
    await flow.open(use.uuid, CLI, 5, setBranch);
    expect((await flow.deliveryOf(use.uuid)).repositories).toEqual([
      { repository: PARSER, target: "idea_branch", pullRequestUrl: null, status: null },
      { repository: CLI, target: "idea_branch", pullRequestUrl: PR(CLI, 5), status: "open" },
    ]);
    expect((await flow.shownSets()).map(({ state }) => state)).toEqual(["done", "in_progress"]);

    // ----- The pull request of set 2 merges too. No set waits for it, and its branch takes no more work in that repository.
    await merge(use.uuid, CLI, 5, setBranch);
    expect((await flow.deliveryOf(use.uuid)).repositories).toEqual([
      { repository: PARSER, target: "idea_branch", pullRequestUrl: null, status: null },
      { repository: CLI, target: "own_pr", pullRequestUrl: PR(CLI, 5), status: "merged" },
    ]);
    // The task of set 2 is still open, so the idea's owner hears about the merge. Without a connection Chorus doesn't watch it.
    const merged = MERGED(CLI, 5);
    expect(await flow.told()).toEqual(!connected ? once : {
      notices: [...once.notices, { recipientUuid: lisa.actorUuid, action: "mentioned", message: merged }], comments: [...once.comments, merged], wakes: 2,
    });
    // Set 2 has an open task, so its review isn't due, and the one of set 1 was asked for once.
    expect(await flow.askedToReview()).toEqual([branch]);
  }

  it("with a Git host connection: set 2 is refused until the host says that both pull requests are merged, the owner is told once, and its task starts on the new branch", async () => {
    await wholeFlow({ connected: true });
  });

  it("with a Git host connection: the owner is told at once when the agent records the second merge and Chorus reads it from the host", async () => {
    await wholeFlow({ connected: true, lastMergeSeenBy: "record" });
  });

  it("without a Git host connection: the same run opens set 2 from an agent's reports, and shows who reported them", async () => {
    await wholeFlow({ connected: false });
  });

  describe("as before", () => {
    it("an idea without its own branch: the sets hold nothing back, and every task gets a pull request of its own", async () => {
      const flow = await plan({ ownBranch: false });
      const { build, publish, use, dev } = flow;
      // The proposal says so before it is submitted.
      expect(flow.issues).toContain("W-SET-OFF");
      expect((await flow.shownSets()).map(({ state }) => state)).toEqual(["can_start", "can_start"]);
      expect(await flow.deliveryOf(use.uuid)).toEqual({ mode: "own_pr" });
      expect((await callRoute(getTaskSet, { uuid: use.uuid }, undefined, "GET")).body.data.taskSet).toMatchObject({ waits: false, set: { state: "can_start" } });

      // Only the dependency holds the last task back, with the text that an agent got before there were sets.
      expect(await refused(dev, "chorus_update_task", { taskUuid: use.uuid, status: "in_progress" })).toContain("Cannot move to in_progress: 1 dependencies not resolved.");
      await flow.startTask(build.uuid);
      await flow.open(build.uuid, PARSER, 1, "feature/parser");
      await flow.finish(build.uuid);
      await flow.startTask(publish.uuid);
      await flow.finish(publish.uuid);
      // The pull request is still open, and the task starts.
      expect(await flow.canStartNow()).toEqual([USE]);
      expect(await flow.startTask(use.uuid)).toMatchObject({ status: "in_progress" });
      await flow.tick();
      expect(await flow.told()).toEqual({ notices: [], comments: [], wakes: 0 });
    });

    it("a proposal without sets: no set, no wait and no message, and the tasks go to the idea's branch", async () => {
      const flow = await plan({ withSets: false });
      const { build, publish, use, dev, pm, ideaUuid, proposalUuid, branch } = flow;
      expect(flow.issues.filter((id) => id.includes("SET"))).toEqual([]);
      expect(await db.taskSet.count({ where: { proposalUuid } })).toBe(0);
      expect([build, publish, use].map(({ taskSetUuid }) => taskSetUuid)).toEqual([null, null, null]);
      expect((await call<{ taskSets?: unknown[] }>(pm, "chorus_get_proposal", { proposalUuid })).taskSets ?? []).toEqual([]);
      expect((await callRoute(getIdeaSets, { uuid: ideaUuid }, undefined, "GET")).body.data).toEqual({ proposalUuid: null, sets: [] });
      expect((await callRoute(getTaskSet, { uuid: use.uuid }, undefined, "GET")).body.data).toEqual({ taskSet: null });

      const onIdeaBranch = (taskUuid: string, parser: { pullRequestUrl: string | null; status: string | null } = { pullRequestUrl: null, status: null }) => ({
        mode: "idea_branch", branch, taskBranch: taskBranchName(taskUuid),
        repositories: [{ repository: PARSER, target: "idea_branch", ...parser }, { repository: CLI, target: "idea_branch", pullRequestUrl: null, status: null }],
      });
      expect(await flow.deliveryOf(use.uuid)).toEqual(onIdeaBranch(use.uuid));
      expect(await refused(dev, "chorus_update_task", { taskUuid: use.uuid, status: "in_progress" })).toContain("Cannot move to in_progress: 1 dependencies not resolved.");
      await flow.startTask(build.uuid);
      await flow.open(build.uuid, PARSER, 1);
      await flow.finish(build.uuid);
      await flow.startTask(publish.uuid);
      await flow.finish(publish.uuid);
      // The idea's pull request is still open, and the last task starts on the same branch and uses that pull request.
      expect(await flow.canStartNow()).toEqual([USE]);
      expect(await flow.startTask(use.uuid)).toMatchObject({ status: "in_progress" });
      expect(await flow.deliveryOf(use.uuid)).toEqual(onIdeaBranch(use.uuid, { pullRequestUrl: PR(PARSER, 1), status: "open" }));
      await flow.tick();
      expect(await flow.told()).toEqual({ notices: [], comments: [], wakes: 0 });
    });
  });
});
