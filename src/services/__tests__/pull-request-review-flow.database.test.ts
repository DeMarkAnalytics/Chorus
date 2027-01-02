// Shared pull requests from the first commit to the merge, in one run: the tools that agents call, the actions behind a person's
// buttons, real Git repositories with the commands from the skills, and the real GitHub provider in front of a stand-in for GitHub.
// Each part has its own test file; this one checks that they fit. Runs on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createTranslator } from "next-intl";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import en from "../../../messages/en.json";
import { gitSandbox } from "../../__tests__/helpers/git-sandbox";
import { GitHubStandIn } from "../git-hosts/__tests__/github-stand-in";
import { callRoute, createWorld, mcpTools, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, lockUrl: "" }));
vi.mock("@/lib/prisma", () => ({
  get prisma() { return state.db; },
  createDedicatedDatabaseClient: () => new pg.Client({ connectionString: state.lockUrl }),
}));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
const pause = vi.hoisted(() => ({ delay: vi.fn(async (..._args: unknown[]) => {}) }));
vi.mock("node:timers/promises", async (original) => ({ ...(await original<object>()), setTimeout: pause.delay }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "tasks") => createTranslator({ locale: "en", messages: en, namespace }) }));

// What a call starts in the background runs here too, and is remembered: the test waits for it, and a failure in it fails the test.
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
// Loaded at the first call: loading it in here would give the services that it imports the functions that nothing remembers.
vi.mock("@/services/pull-request-review-notice.service", () => {
  type Service = typeof import("@/services/pull-request-review-notice.service");
  const real = () => vi.importActual<Service>("@/services/pull-request-review-notice.service");
  return {
    refreshReviewState: async (...input: Parameters<Service["refreshReviewState"]>) => (await real()).refreshReviewState(...input),
    refreshOpenReviews: async (...input: Parameters<Service["refreshOpenReviews"]>) => (await real()).refreshOpenReviews(...input),
    startReviewRefresh: (...input: Parameters<Service["startReviewRefresh"]>) => { started.work.push(real().then((service) => service.refreshReviewState(...input))); },
    startReviewRefreshOfTasks: (...input: Parameters<Service["startReviewRefreshOfTasks"]>) => { started.work.push(real().then((service) => service.refreshReviewsOfTasks(...input))); },
  };
});

import { GET as getBranches } from "@/app/api/ideas/[uuid]/branches/route";
import { approveProposalAction } from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import { updateTaskStatusAction, verifyTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { markCriteriaAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { setBranchName, suggestBranchName } from "@/services/idea-branches/branch-name";
import type { IdeaRepositoryView } from "@/services/idea-branches/view.service";
import type { IdeaReviewView } from "@/services/pull-request-review-view.service";
import { ideasAwaitingMerge, type ReviewGroup, type ReviewScope } from "@/services/pull-request-review.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `review-flow-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1" },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "review_flow", APP), embedded: "" }] : []),
];

// GitHub asks for an approval before a merge in the second repository only.
const PARSER = "acme/parser";
const CLI = "acme/cli";
const BASE = "main";
const TOKEN = "github_pat_forTheStandInOnly";
const TITLE = "Read CSV files";
const LONG_TEXT = "The parser is published as a package, and the command line tool then reads files with it. ".repeat(3);
const PR = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`;
const lines = (text: string) => text.split("\n").filter(Boolean);

const skill = (name: string) => readFileSync(path.resolve(__dirname, `../../../public/skill/${name}/SKILL.md`), "utf8");
const SKILLS = { worker: skill("develop-chorus"), taskReviewer: skill("task-reviewer-chorus"), finalReviewer: skill("code-reviewer-chorus"), orchestrator: skill("orchestrate-chorus") };
/** The commands of the skills. Each one must stand in the skill of whoever runs it. */
const GIT = {
  worker: {
    fetch: "git fetch --prune origin",
    createBranch: 'git push origin "refs/remotes/origin/$BASE:refs/heads/$BRANCH"',
    startTask: 'git switch -c "$TASK_BRANCH" --no-track "origin/$BRANCH"',
    continueTask: 'git switch "$TASK_BRANCH"',
    commit: 'git commit -m "<what changed>" --trailer "Chorus-Task: $TASK"',
    rebase: 'git rebase "origin/$BRANCH"',
    deliver: 'git push origin "HEAD:refs/heads/$BRANCH"',
    detach: 'git switch --detach "origin/$BRANCH"',
    mergeBase: 'git merge "origin/$BASE"',
    finishMerge: "git commit --no-edit",
  },
  taskReviewer: {
    fetch: "git fetch origin",
    commits: 'git log --no-merges --reverse --format=%H --grep="^Chorus-Task: $TASK\\$" "origin/$BASE..origin/$BRANCH"',
  },
  finalReviewer: {
    fetch: "git fetch origin",
    commits: `git log --no-merges --format='%h %s' "$REVIEWED..origin/$BRANCH" "^origin/$BASE"`,
    merges: 'git rev-list --merges "$REVIEWED..origin/$BRANCH" "^origin/$BASE"',
    mergeDiff: 'git show --remerge-diff --format= "$MERGE"',
  },
};
const ORCHESTRATOR_GIT = GIT.finalReviewer;

const ASK = (branch: string) =>
  `Every task on branch \`${branch}\` is finished. Next: merge main in, run the tests, have the final review done, record it, and take the PRs out of draft.`;
const UNREVIEWED = (link: string) => `${link} has commits that no review covers. If they only bring in main, record that. Otherwise have them reviewed.`;
const CLOSED = (repo: string, number: number) =>
  `PR [${repo}#${number}](${PR(repo, number)}) changed:\n- Closed without a merge\n\nNext: if it is still needed, open a new PR and record it. Otherwise say on this page why not.`;
const LEAVE = (branch: string, ...links: string[]) => `The final review of branch \`${branch}\` covers the newest commits. Take these PRs out of draft: ${links.join(", ")}`;

it("every Git command that this test runs stands in the skill of the agent that runs it", () => {
  for (const [role, commands] of Object.entries(GIT)) {
    for (const command of Object.values(commands)) expect(SKILLS[role as keyof typeof GIT], `${role}: ${command}`).toContain(command);
  }
  for (const command of Object.values(ORCHESTRATOR_GIT)) expect(SKILLS.orchestrator, `orchestrator: ${command}`).toContain(command);
});

describe.each(backends)("shared pull requests from the first commit to the merge on $name", { timeout: 120_000 }, ({ start, embedded }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let sandbox: ReturnType<typeof gitSandbox>;
  let github: GitHubStandIn;

  beforeAll(async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", embedded);
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    backend = start();
    ({ db } = await backend);
    state.db = db;
    if (databaseUrl) {
      const [{ name }] = await db.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
      state.lockUrl = Object.assign(new URL(databaseUrl), { pathname: `/${name}` }).href;
    }
    refresh = await import("../idea-branches/refresh");
    connections = await import("../git-hosts/connection.service");
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await (await backend?.catch(() => undefined))?.stop();
  }, 60_000);

  async function settled() {
    while (started.work.length) await Promise.all(started.work.splice(0));
  }

  beforeEach(async () => {
    // A tick looks at the ideas and connections of every company, so nothing of the test before may be left.
    await db.ideaRepository.deleteMany();
    await db.taskSet.deleteMany();
    await db.gitHostConnection.deleteMany();
    await db.gitHostEnvironmentState.deleteMany();
    w = await createWorld(db);
    state.auth = w.person;
    sandbox = gitSandbox("chorus-review-flow-");
    github = new GitHubStandIn(sandbox.dir, TOKEN);
    vi.stubGlobal("fetch", github.fetch);
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await settled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    sandbox.remove();
    expect(github.problems).toEqual([]);
  });

  // ===== Git =====

  /** Runs a skill's command in a clone, with the variables that the skill names. It must succeed. */
  function run(dir: string, command: string, variables: Record<string, string> = {}): string {
    const { status, stdout, stderr } = sandbox.shell(dir, command, { BASE, ...variables });
    if (status !== 0) throw new Error(`${command}\nexit ${status}\n${stdout}\n${stderr}`);
    return stdout;
  }
  let clones = 0;
  /** A checkout of its own, as each agent has one. */
  function clone(repo: string): string {
    const dir = path.join(sandbox.dir, `clone-${++clones}`);
    sandbox.git(sandbox.dir, "clone", "--quiet", github.remote(repo), dir);
    return dir;
  }
  /** The same checkout each time for one agent's work in a repository. */
  const checkouts = new Map<string, string>();
  function checkout(who: string, repo: string): string {
    const key = `${sandbox.dir} ${who} ${repo}`;
    const dir = checkouts.get(key) ?? clone(repo);
    checkouts.set(key, dir);
    return dir;
  }
  const tip = (repo: string, branch: string) => sandbox.git(github.remote(repo), "rev-parse", `refs/heads/${branch}`);
  const write = (dir: string, file: string, text: string) => {
    writeFileSync(path.join(dir, file), text);
    sandbox.git(dir, "add", file);
  };
  /** Other work reaches main, as a merged pull request of another idea does. */
  function moveMain(repo: string, file: string, text: string) {
    const dir = checkout("somebody else", repo);
    sandbox.git(dir, "pull", "--quiet", "origin", BASE);
    write(dir, file, text);
    sandbox.git(dir, "commit", "--quiet", "-m", `other work on ${file}`);
    sandbox.git(dir, "push", "--quiet", "origin", BASE);
  }
  function createRepository(repo: string, options?: { approvalRequired: boolean }) {
    sandbox.git(sandbox.dir, "init", "--quiet", "--bare", "--initial-branch=main", github.remote(repo));
    const dir = clone(repo);
    sandbox.git(dir, "switch", "--quiet", "-c", BASE);
    write(dir, "README.md", "one\ntwo\nthree\n");
    sandbox.git(dir, "commit", "--quiet", "-m", "first commit");
    sandbox.git(dir, "push", "--quiet", "origin", BASE);
    github.addRepository(repo, options);
  }
  /** "Deliver to the idea's branch": one commit for a task, pushed to the shared branch. Returns its ID there. */
  function deliver(task: string, repo: string, branch: string, file: string, text: string): string {
    const isNew = !checkouts.has(`${sandbox.dir} ${task} ${repo}`);
    const dir = checkout(task, repo);
    const variables = { TASK: task, BRANCH: branch, TASK_BRANCH: `chorus-task/${task}` };
    run(dir, GIT.worker.fetch);
    if (sandbox.shell(dir, `git rev-parse --verify --quiet "refs/remotes/origin/${branch}"`).status !== 0) {
      run(dir, GIT.worker.createBranch, variables);
      run(dir, GIT.worker.fetch);
    }
    run(dir, isNew ? GIT.worker.startTask : GIT.worker.continueTask, variables);
    run(dir, GIT.worker.rebase, variables);
    write(dir, file, text);
    run(dir, GIT.worker.commit.replace("<what changed>", `change ${file}`), variables);
    run(dir, GIT.worker.rebase, variables);
    run(dir, GIT.worker.deliver, variables);
    return sandbox.git(dir, "rev-parse", "HEAD");
  }
  /** Step 6 of the same section: the idea's agent merges main in. `resolve`: the file and its text when that stops at a conflict. */
  function mergeMainIn(repo: string, branch: string, resolve?: { file: string; text: string }): string {
    const dir = checkout("Lisa", repo);
    run(dir, GIT.worker.fetch);
    run(dir, GIT.worker.detach, { BRANCH: branch });
    if (resolve) {
      expect(sandbox.shell(dir, GIT.worker.mergeBase, { BASE }).stdout).toContain("CONFLICT");
      write(dir, resolve.file, resolve.text);
      run(dir, GIT.worker.finishMerge);
    } else run(dir, GIT.worker.mergeBase);
    run(dir, GIT.worker.deliver, { BRANCH: branch });
    return sandbox.git(dir, "rev-parse", "HEAD");
  }
  /** What came after a review, by the skills' commands: the commits' subjects, and what the merges changed by themselves. */
  function after(repo: string, branch: string, reviewed: string) {
    const dir = checkout("Marge", repo);
    const variables = { REVIEWED: reviewed, BRANCH: branch };
    run(dir, GIT.finalReviewer.fetch);
    const merges = lines(run(dir, GIT.finalReviewer.merges, variables));
    return {
      commits: lines(run(dir, GIT.finalReviewer.commits, variables)).map((line) => line.replace(/^\w+ /, "")),
      merges: merges.length, mergeDiff: merges.map((merge) => run(dir, GIT.finalReviewer.mergeDiff, { MERGE: merge })).join("\n"),
    };
  }

  // ===== Chorus =====

  type Tools = ReturnType<typeof mcpTools>;
  /** A tool call that has to succeed. */
  async function call<T = { uuid: string }>(tools: Tools, name: string, input: Record<string, unknown>): Promise<T> {
    const { isError, text } = await tools.call(name, input);
    if (isError) throw new Error(`${name} was refused: ${text}`);
    await settled();
    return JSON.parse(text.split("\nNote:")[0]) as T;
  }
  const online = async (agent: AgentAuthContext) => {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: `/work/${agent.actorUuid}` };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
  };

  /**
   * An approved proposal of the idea that Lisa's work leads: Homer has its tasks, and Marge reviews. `connected`: Chorus reads the
   * pull requests from GitHub. Without that, all it knows is what the agents report.
   */
  async function plan(titles: string[], { connected = true, sets = [] as { title: string; reason?: string; tasks: string[] }[] } = {}) {
    if (connected) {
      const admin = { ...w.person, workspaceAdmin: true } as AuthContext;
      expect(await connections.setGitHostConnection(admin, "github", { token: TOKEN }, new AbortController().signal)).toBeTruthy();
    }
    createRepository(PARSER);
    createRepository(CLI, { approvalRequired: true });
    const [lisa, homer, marge] = [await w.newAgent("Lisa", ["pm_agent"]), await w.newAgent("Homer", ["developer_agent"]), await w.newAgent("Marge", ["developer_agent"])];
    for (const agent of [lisa, marge]) await online(agent);
    const ideaUuid = await w.newIdea({ title: TITLE, includesUi: false, includesUiSetByType: "user" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true, assigneeType: "agent", assigneeUuid: lisa.actorUuid } });
    const lead = mcpTools((server) => { registerPmTools(server, lisa); registerDeveloperTools(server, lisa); registerPublicTools(server, lisa); });
    const dev = mcpTools((server) => { registerDeveloperTools(server, homer); registerPublicTools(server, homer); });
    const reviewer = mcpTools((server) => registerPublicTools(server, marge));

    const { uuid: proposalUuid } = await call(lead, "chorus_pm_create_proposal", {
      projectUuid: w.projectUuid, title: TITLE, description: "Publish the parser, then use it.", inputType: "idea", inputUuids: [ideaUuid],
      repositories: [PARSER, CLI].map((repo) => `https://github.com/${repo}`),
    });
    await call(lead, "chorus_pm_add_document_draft", { proposalUuid, type: "tech_design", title: "Tech design", content: LONG_TEXT });
    const drafts = new Map<string, string>();
    for (const title of titles) {
      const { draftUuid } = await call<{ draftUuid: string }>(lead, "chorus_pm_add_task_draft", {
        proposalUuid, title, description: "As the tech design says.", kind: "implementation", priority: "medium", storyPoints: 1, acceptanceCriteriaItems: [{ description: "It works" }],
        dependsOnDraftUuids: [...drafts.values()].slice(0, 1),
      });
      drafts.set(title, draftUuid);
    }
    if (sets.length) {
      await call(lead, "chorus_pm_set_task_sets", { proposalUuid, sets: sets.map(({ tasks, ...set }) => ({ ...set, taskDraftUuids: tasks.map((title) => drafts.get(title)) })) });
    }
    await call(lead, "chorus_pm_submit_proposal", { proposalUuid });
    expect(await approveProposalAction(proposalUuid)).toEqual({ success: true });
    await settled();
    const tasks = await db.task.findMany({ where: { proposalUuid }, select: { uuid: true, title: true, taskSetUuid: true } });
    for (const { uuid } of tasks) await call(lead, "chorus_pm_assign_task", { taskUuid: uuid, agentUuid: homer.actorUuid });
    const uuidOf = (title: string) => tasks.find((task) => task.title === title)!.uuid;
    const branch = suggestBranchName(ideaUuid, TITLE);

    // ----- What the agents do.
    const begin = (task: string) => call(dev, "chorus_update_task", { taskUuid: task, status: "in_progress" });
    const submit = (task: string) => call(dev, "chorus_submit_for_verify", { taskUuid: task, summary: "Done as planned" });
    /** Reports a pull request with everything that `gh pr view` says, by the rule in the skills. */
    const report = async (tools: Tools, target: { taskUuid: string } | { ideaUuid: string }, repo: string, number: number) => {
      const seen = github.view(repo, number)!;
      const isOpen = seen.state === "OPEN" && !seen.isDraft;
      const status = seen.state === "OPEN" ? (seen.isDraft ? "draft" : seen.reviewDecision === "APPROVED" ? "approved" : "open") : seen.state.toLowerCase();
      const canMerge = isOpen ? ["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(seen.mergeStateStatus) : false;
      await call(tools, "chorus_record_branch", {
        ...target, repository: repo, branch: seen.headRefName, pullRequestUrl: PR(repo, number), status,
        headSha: seen.headRefOid, changedLines: seen.additions + seen.deletions, changedFiles: seen.changedFiles, ...(!(isOpen && seen.mergeStateStatus === "UNKNOWN") && { canMerge }),
      });
    };
    /** Homer opens the shared draft for a task, or adds his task to the one that is there. */
    const openDraft = async (task: string, repo: string, name = branch, number = github.open(repo, name)) => {
      await report(dev, { taskUuid: task }, repo, number);
      return number;
    };
    /** Time passes: the timer runs. Without a connection, Lisa reports first what GitHub says now. */
    const look = async (...pullRequests: [string, number][]) => {
      // GitHub works out whether a new commit merges only after somebody asked, so the first answer can't say it yet.
      for (let pass = 0; pass < 2; pass++) {
        if (!connected) for (const [repo, number] of pullRequests) await report(lead, { ideaUuid }, repo, number);
        expect(await refresh.runPullRequestRefresh()).toBe(true);
        await settled();
      }
    };
    /** Moves the marks of a wait back, as if it had begun earlier. */
    const wait = async (minutes: number) => {
      const earlier = (date: Date | null) => date && new Date(date.getTime() - minutes * 60_000);
      for (const row of await db.pullRequestReviewState.findMany()) await db.pullRequestReviewState.update({ where: { branchUuid: row.branchUuid }, data: { unreviewedSince: earlier(row.unreviewedSince) } });
      for (const { ideaUuid, branch, canLeaveSince } of await db.ideaReviewGroup.findMany()) {
        await db.ideaReviewGroup.update({ where: { ideaUuid_branch: { ideaUuid, branch } }, data: { canLeaveSince: earlier(canLeaveSince) } });
      }
    };

    // ----- What the reviewer does, knowing only the request.
    const ask = async (target: Record<string, unknown>) => {
      const { commentUuid, reviewRequestUuid } = await call<{ commentUuid: string; reviewRequestUuid: string }>(lead, "chorus_request_review", { ...target, reviewerUuid: marge.actorUuid });
      const { comments } = await call<{ comments: { uuid: string; content: string }[] }>(reviewer, "chorus_get_comments", { targetType: target.targetType, targetUuid: target.targetUuid });
      return { reviewRequestUuid, request: comments.find(({ uuid }) => uuid === commentUuid)!.content };
    };
    const answer = async (targetType: string, targetUuid: string, reviewRequestUuid: string, result: string) =>
      (await call(reviewer, "chorus_add_comment", { targetType, targetUuid, reviewRequestUuid, content: `Read the commits and ran the tests.\n\nVERDICT: ${result}` })).uuid;
    /** Reviews a task. Returns the commits that the request leads to, by repository, found in a checkout of the reviewer's own. */
    const reviewTask = async (task: string, round: number, result: "PASS" | "FAIL") => {
      const { request, reviewRequestUuid } = await ask({ targetType: "task", targetUuid: task, round });
      const [, named] = /^Commits of this task: only those with the line "Chorus-Task: (.+)"$/m.exec(request)!;
      const shared = [...request.matchAll(/^Shared branch: (\S+) in (\S+), pull request: (\S+)$/gm)].map(([, name, repository, url]) => ({ branch: name, repository, pullRequestUrl: url }));
      const { reviewScope } = await call<{ reviewScope: ReviewScope }>(reviewer, "chorus_get_task", { taskUuid: task });
      expect(reviewScope).toEqual({ commitLine: `Chorus-Task: ${named}`, branches: shared });
      const found = Object.fromEntries(shared.map((place) => {
        const dir = checkout("Marge", place.repository);
        run(dir, GIT.taskReviewer.fetch);
        return [place.repository, lines(run(dir, GIT.taskReviewer.commits, { TASK: named, BRANCH: place.branch }))];
      }));
      await answer("task", task, reviewRequestUuid, result);
      return found;
    };
    /** Reviews a shared branch, and Lisa records the result with the commits that Marge read. */
    const reviewBranch = async (round: number, result: "PASS" | "PASS WITH NOTES" | "FAIL", name = branch) => {
      const { request, reviewRequestUuid } = await ask({ targetType: "idea", targetUuid: ideaUuid, round, branch: name });
      const [, kind] = /^Review kind: (\w+) /m.exec(request)!;
      const open = [...request.matchAll(/^Open pull request: https:\/\/github\.com\/(\S+)\/pull\/(\d+), reviewed commit: (\w+)$/gm)]
        .map(([, repo, number, reviewed]) => ({ repo, number: Number(number), reviewed }));
      const read = open.map(({ repo, number, reviewed }) => ({ repo, number, headSha: tip(repo, name), new: reviewed === "none" ? null : after(repo, name, reviewed) }));
      const commentUuid = await answer("idea", ideaUuid, reviewRequestUuid, result);
      const { pullRequests } = await group(name);
      const recorded = read.map(({ repo, number, headSha }) => ({ branchUuid: pullRequests.find((found) => found.repository === repo && found.number === number)!.branchUuid, headSha }));
      await call(lead, "chorus_record_final_review", { ideaUuid, kind, result: result === "FAIL" ? "fail" : "pass", commentUuid, pullRequests: recorded });
      return { kind, read };
    };
    /** Lisa records that a pull request only took in main. */
    const recordMainUpdate = async (repo: string, headSha: string, name = branch) => {
      const { branchUuid } = (await group(name)).pullRequests.find(({ repository }) => repository === repo)!;
      await call(lead, "chorus_record_final_review", { ideaUuid, kind: "main_update", result: "pass", pullRequests: [{ branchUuid, headSha }] });
    };

    // ----- What the person does.
    const sendBack = async (task: string) => expect(await updateTaskStatusAction(task, "in_progress", "to_verify")).toEqual({ success: true });
    const verify = async (task: string) => {
      const [criterion] = await db.acceptanceCriterion.findMany({ where: { taskUuid: task }, select: { uuid: true } });
      expect(await markCriteriaAction(task, [{ uuid: criterion.uuid, status: "passed" }])).toMatchObject({ success: true });
      expect(await verifyTaskAction(task)).toEqual({ success: true });
      await settled();
    };

    // ----- What everybody sees.
    const groups = async () => (await call<{ reviewGroups: ReviewGroup[] }>(lead, "chorus_get_idea", { ideaUuid })).reviewGroups;
    const group = async (name = branch) => (await groups()).find((found) => found.branch === name)!;
    /** The idea's page for the person: the state of each pull request, and what is missing. */
    const page = async () => {
      const { status, body } = await callRoute(getBranches, { uuid: ideaUuid }, undefined, "GET");
      await settled();
      expect(status).toBe(200);
      const { repositories, review } = body.data as { repositories: IdeaRepositoryView[]; review: IdeaReviewView };
      return repositories.flatMap(({ repo, branches }) => branches.flatMap(({ uuid, pullRequest }) => {
        const found = review.pullRequests.find(({ branchUuid }) => branchUuid === uuid);
        return found ? [{ ...found, name: `${repo}#${pullRequest!.number}` }] : [];
      }));
    };
    const states = async () => Object.fromEntries((await page()).map(({ name, state }) => [name, state]));
    const statusOf = async (task: string) => (await db.task.findUniqueOrThrow({ where: { uuid: task } })).status;
    /** What Chorus told Lisa, which is also a comment on the idea each time, and what it told the person. */
    const told = async () => {
      const sent = await db.notification.findMany({ where: { companyUuid: w.companyUuid, entityType: "idea", entityUuid: ideaUuid, actorType: "system" }, orderBy: { id: "asc" } });
      const comments = await db.comment.findMany({ where: { companyUuid: w.companyUuid, targetUuid: ideaUuid, authorType: "system" }, orderBy: { id: "asc" } });
      const lead = sent.filter(({ recipientUuid }) => recipientUuid === lisa.actorUuid).map(({ message }) => message);
      expect(comments.map(({ content }) => content)).toEqual(lead);
      return { lead, person: sent.filter(({ recipientUuid }) => recipientUuid === w.person.actorUuid).map(({ action, message }) => `${action} ${message.split(" ", 1)[0]}`) };
    };
    const awaitsMerge = async () => (await ideasAwaitingMerge(db as never, w.companyUuid, [ideaUuid])).has(ideaUuid);
    return {
      lead, dev, ideaUuid, proposalUuid, branch, uuidOf, tasks, begin, submit, report, openDraft, look, wait, reviewTask, reviewBranch, recordMainUpdate, sendBack, verify,
      group, groups, page, states, statusOf, told, awaitsMerge,
    };
  }
  type Flow = Awaited<ReturnType<typeof plan>>;
  /** A task from its start to "done", with one commit in one repository. */
  async function wholeTask(flow: Flow, task: string, repo: string, file: string, text: string, name = flow.branch) {
    await flow.begin(task);
    const commit = deliver(task, repo, name, file, text);
    const isOpen = github.view(repo, 1) !== null && (await flow.group(name))?.pullRequests.some(({ repository }) => repository === repo);
    const number = isOpen ? (await flow.group(name)).pullRequests.find(({ repository }) => repository === repo)!.number : undefined;
    await flow.openDraft(task, repo, name, number);
    await flow.submit(task);
    expect((await flow.reviewTask(task, 1, "PASS"))[repo]).toContain(commit);
    await flow.verify(task);
    return commit;
  }

  const READY = (repo: string, number = 1) => `pull_request_ready ${PR(repo, number)}`;
  const [BUILD, READ, DOCS] = ["Build the parser", "Read files in the tool", "Describe both"];
  const [P1, C1] = [`${PARSER}#1`, `${CLI}#1`];

  it.each([{ connected: true }, { connected: false }])("one idea, three tasks, two repositories (connected to GitHub: $connected)", async ({ connected }) => {
    const flow = await plan([BUILD, READ, DOCS], { connected });
    const { branch, lead, ideaUuid } = flow;
    const [build, read, docs] = [BUILD, READ, DOCS].map(flow.uuidOf);
    const C2 = `${CLI}#2`;
    const both: [string, number][] = [[PARSER, 1], [CLI, 2]];

    // ----- The first task opens the first draft. The tool's repository has no pull request yet.
    await flow.begin(build);
    const parserCommits = [deliver(build, PARSER, branch, "parser.ts", "export const parse = 1;\n")];
    github.isDown = true;
    await flow.openDraft(build, PARSER);
    expect(await flow.states()).toEqual({ [P1]: connected ? "unknown" : "draft" });
    github.isDown = false;
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "draft" });
    expect(await flow.group()).toMatchObject({ tasks: { finished: 0, total: 3 }, canLeaveDraft: false, missing: ["tasks_open", "final_review"] });

    // ----- The other two tasks go to the same branch. One of them changes both repositories.
    parserCommits.push(deliver(build, PARSER, branch, "parser.ts", "export const parse = 2;\n"));
    await flow.report(flow.dev, { taskUuid: build }, PARSER, 1);
    await flow.submit(build);
    expect(await flow.reviewTask(build, 1, "PASS")).toEqual({ [PARSER]: parserCommits });
    await flow.verify(build);

    await flow.begin(read);
    await flow.begin(docs);
    const readCommits = [deliver(read, CLI, branch, "tool.ts", "read()\n")];
    await flow.openDraft(read, CLI);
    // The first pull request of the tool is closed by mistake, and a second one takes its place.
    github.close(CLI, 1);
    await flow.look([CLI, 1]);
    expect(await flow.states()).toEqual({ [P1]: "draft", [`${CLI}#1`]: "closed" });
    expect((await flow.group()).missing).toEqual(["tasks_open", "pull_request", "final_review"]);
    // Its work isn't finished, so Lisa hears about it. Without a connection Chorus doesn't watch it.
    const closed = connected ? [CLOSED(CLI, 1)] : [];
    expect(await flow.told()).toEqual({ lead: closed, person: [] });
    await flow.openDraft(read, CLI);
    const docsCommits = { [PARSER]: [deliver(docs, PARSER, branch, "docs.md", "The parser\n")], [CLI]: [deliver(docs, CLI, branch, "docs.md", "The tool\n")] };
    for (const [repo, number] of both) await flow.openDraft(docs, repo, branch, number);

    // ----- Somebody takes a pull request out of draft too early: it says that it isn't finished.
    github.ready(PARSER, 1);
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "not_finished", [C2]: "draft" });
    github.ready(PARSER, 1, false);

    // ----- One task fails its review while the other passes. Each request leads to the commits of its own task only.
    await flow.submit(read);
    await flow.submit(docs);
    expect(await flow.reviewTask(read, 1, "FAIL")).toEqual({ [CLI]: readCommits });
    expect(await flow.reviewTask(docs, 1, "PASS")).toEqual(docsCommits);
    await flow.sendBack(read);
    await flow.verify(docs);
    expect([await flow.statusOf(build), await flow.statusOf(read), await flow.statusOf(docs)]).toEqual(["done", "in_progress", "done"]);
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "draft", [C2]: "draft" });
    expect(await flow.group()).toMatchObject({ tasks: { finished: 2, total: 3 }, canLeaveDraft: false, missing: ["tasks_open", "final_review"] });
    expect(await flow.told()).toEqual({ lead: closed, person: [] });

    // ----- The fix is a new commit of the same task. With the last task done, Lisa is asked for the final review, once.
    readCommits.push(deliver(read, CLI, branch, "tool.ts", "read(file)\n"));
    await flow.report(flow.dev, { taskUuid: read }, CLI, 2);
    await flow.submit(read);
    expect(await flow.reviewTask(read, 2, "PASS")).toEqual({ [CLI]: readCommits });
    await flow.verify(read);
    await flow.look(...both);
    expect(await flow.told()).toEqual({ lead: [...closed, ASK(branch)], person: [] });
    expect(await flow.group()).toMatchObject({ canLeaveDraft: false, missing: ["final_review"] });
    expect(await flow.awaitsMerge()).toBe(true);

    // ----- Lisa merges main in and has both pull requests reviewed at once. Only then may they leave draft, together.
    moveMain(PARSER, "other.md", "other work\n");
    mergeMainIn(PARSER, branch);
    await flow.look(...both);
    expect(await flow.reviewBranch(1, "PASS WITH NOTES")).toEqual({ kind: "full", read: both.map(([repo, number]) => ({ repo, number, headSha: tip(repo, branch), new: null })) });
    await flow.look(...both);
    expect(await flow.group()).toMatchObject({ canLeaveDraft: true, missing: [] });
    expect(await flow.states()).toEqual({ [P1]: "draft", [C2]: "draft" });

    // ----- The drafts stay for 15 minutes, so Lisa is told once to take both out.
    await flow.wait(16);
    await flow.look(...both);
    await flow.look(...both);
    const messages = [...closed, ASK(branch), LEAVE(branch, PR(PARSER, 1), PR(CLI, 2))];
    expect(await flow.told()).toEqual({ lead: messages, person: [] });

    // ----- Out of draft. GitHub has not worked out yet whether they merge, and then the second one needs an approval.
    for (const [repo, number] of both) {
      github.ready(repo, number);
      await flow.report(lead, { ideaUuid }, repo, number);
    }
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "ready", [C2]: "in_review" });
    expect(await flow.told()).toEqual({ lead: messages, person: [READY(PARSER)] });
    github.approve(CLI, 2);
    if (!connected) {
      // Nobody tells Chorus about an approval on GitHub until an agent reports again.
      await refresh.runPullRequestRefresh();
      expect(await flow.states()).toEqual({ [P1]: "ready", [C2]: "in_review" });
    }
    await flow.look(...both);
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "ready", [C2]: "ready" });
    expect(await flow.told()).toEqual({ lead: messages, person: [READY(PARSER), READY(CLI, 2)] });
    expect((await flow.page()).map(({ source, by }) => [source, by?.name ?? null])).toEqual(both.map(() => (connected ? ["host", null] : ["report", "Lisa"])));

    // ----- A person merges them on GitHub.
    github.merge(PARSER, 1);
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "merged", [C2]: "ready" });
    expect(await flow.awaitsMerge()).toBe(true);
    github.merge(CLI, 2);
    await flow.look(...both);
    expect(await flow.states()).toEqual({ [P1]: "merged", [C2]: "merged" });
    expect(await flow.awaitsMerge()).toBe(false);
    expect(await flow.told()).toEqual({ lead: messages, person: [READY(PARSER), READY(CLI, 2)] });
    // Without a connection, GitHub was never asked. With one, only for the recorded pull requests.
    expect([...new Set(github.asked)].sort()).toEqual(connected ? [`${CLI}#1`, C2, P1] : []);
  });

  it.each([{ connected: true }, { connected: false }])("after the pull requests left draft: a fix, an update from main, and an update that resolved a conflict (connected to GitHub: $connected)", async ({ connected }) => {
    const flow = await plan([BUILD, READ], { connected });
    const look = () => flow.look([PARSER, 1], [CLI, 1]);
    const { branch, lead, ideaUuid, proposalUuid } = flow;
    await wholeTask(flow, flow.uuidOf(BUILD), PARSER, "parser.ts", "one\n");
    await wholeTask(flow, flow.uuidOf(READ), CLI, "tool.ts", "one\n");
    await flow.reviewBranch(1, "PASS");
    for (const repo of [PARSER, CLI]) {
      github.ready(repo, 1);
      await flow.report(lead, { ideaUuid }, repo, 1);
    }
    github.approve(CLI, 1);
    await look();
    const ready = { [P1]: "ready", [C1]: "ready" };
    expect(await flow.states()).toEqual(ready);
    const messages = [ASK(branch)];
    expect(await flow.told()).toEqual({ lead: messages, person: [READY(PARSER), READY(CLI)] });

    // ----- Main moves on. GitHub needs a moment to work out again whether the pull request merges, and nobody is told twice.
    moveMain(PARSER, "main.md", "work of another idea\n");
    if (!connected) await flow.report(lead, { ideaUuid }, PARSER, 1);
    const unknown = { [P1]: "in_review", [C1]: "ready" };
    let duringPass: object | undefined;
    if (connected) pause.delay.mockImplementationOnce(async () => { duringPass = await flow.states(); });
    await refresh.runPullRequestRefresh();
    // With a connection, the same pass asks again and gets the answer.
    expect(duringPass).toEqual(connected ? unknown : undefined);
    expect(await flow.states()).toEqual(connected ? ready : unknown);
    await look();
    expect(await flow.states()).toEqual(ready);
    expect((await flow.told()).person).toEqual([READY(PARSER), READY(CLI)]);

    // ----- A fix that a reviewer on GitHub asked for: only that pull request changes its state, and it stays out of draft.
    const { tasks: [fix] } = await call<{ tasks: { uuid: string }[] }>(lead, "chorus_create_tasks", {
      projectUuid: w.projectUuid, proposalUuid, tasks: [{ title: "Fix the parser", acceptanceCriteriaItems: [{ description: "It works" }] }],
    });
    await call(lead, "chorus_pm_assign_task", { taskUuid: fix.uuid, agentUuid: (await db.task.findUniqueOrThrow({ where: { uuid: flow.uuidOf(BUILD) } })).assigneeUuid });
    const fixed = await wholeTask(flow, fix.uuid, PARSER, "parser.ts", "one\ntwo\n");
    await look();
    expect(await flow.states()).toEqual({ [P1]: "new_commits", [C1]: "ready" });
    expect(github.view(PARSER, 1)!.isDraft).toBe(false);

    // ----- A review of only that commit brings the earlier state back, and the person hears of it once more.
    const { kind, read } = await flow.reviewBranch(1, "PASS");
    expect(kind).toBe("new_commits");
    expect(read).toEqual([
      { repo: PARSER, number: 1, headSha: fixed, new: { commits: ["change parser.ts"], merges: 0, mergeDiff: "" } },
      { repo: CLI, number: 1, headSha: tip(CLI, branch), new: { commits: [], merges: 0, mergeDiff: "" } },
    ]);
    await look();
    expect(await flow.states()).toEqual(ready);
    const person = [READY(PARSER), READY(CLI), READY(PARSER)];
    expect(await flow.told()).toEqual({ lead: [...messages], person });

    // ----- "Update branch" on GitHub without a conflict: one message to the agent after 15 minutes, and no review.
    const [{ reviewedAt }] = await flow.page();
    const reviewed = tip(PARSER, branch);
    moveMain(PARSER, "other.md", "other work\n");
    const updated = mergeMainIn(PARSER, branch);
    await look();
    expect(await flow.states()).toEqual({ [P1]: "new_commits", [C1]: "ready" });
    expect((await flow.told()).lead).toEqual(messages);
    await flow.wait(16);
    await look();
    await look();
    messages.push(UNREVIEWED(PR(PARSER, 1)));
    expect((await flow.told()).lead).toEqual(messages);
    expect(after(PARSER, branch, reviewed)).toEqual({ commits: [], merges: 1, mergeDiff: "" });
    await flow.recordMainUpdate(PARSER, updated);
    await look();
    expect(await flow.states()).toEqual(ready);
    expect((await flow.page())[0]).toMatchObject({ reviewedSha: updated, reviewedAt });
    expect(await flow.told()).toEqual({ lead: messages, person });

    // ----- An update that resolved a conflict has content of its own. The same commands show it, and it is reviewed.
    moveMain(PARSER, "README.md", "one\nfrom main\nthree\n");
    deliver(fix.uuid, PARSER, branch, "README.md", "one\nfrom the branch\nthree\n");
    await flow.report(lead, { ideaUuid }, PARSER, 1);
    await flow.reviewBranch(1, "PASS");
    await look();
    expect(await flow.states()).toEqual({ [P1]: "in_review", [C1]: "ready" });
    const beforeConflict = tip(PARSER, branch);
    mergeMainIn(PARSER, branch, { file: "README.md", text: "one\nfrom both\nthree\n" });
    await look();
    expect(await flow.states()).toEqual({ [P1]: "new_commits", [C1]: "ready" });
    expect(after(PARSER, branch, beforeConflict)).toEqual({ commits: [], merges: 1, mergeDiff: expect.stringContaining("+from both") });
    expect((await flow.reviewBranch(1, "PASS")).read[0].new).toEqual({ commits: [], merges: 1, mergeDiff: expect.stringContaining("+from both") });
    await look();
    expect(await flow.states()).toEqual(ready);
  });

  it.each([{ connected: true }, { connected: false }])("a pull request with more than 10,000 changed lines (connected to GitHub: $connected)", async ({ connected }) => {
    const flow = await plan([BUILD, READ], { connected });
    const tooLarge = `pull_request_too_large ${PR(PARSER, 1)}`;
    await wholeTask(flow, flow.uuidOf(BUILD), PARSER, "table.csv", "1,2\n".repeat(10_001));
    await flow.look([PARSER, 1]);
    await flow.look([PARSER, 1]);
    expect(await flow.told()).toEqual({ lead: [], person: [tooLarge] });
    expect((await flow.page())[0].size).toEqual({ lines: 10_001, files: 1, tooLarge: true });

    // Work goes on as usual, and nobody is told again.
    await wholeTask(flow, flow.uuidOf(READ), PARSER, "tool.ts", "one\n");
    await flow.reviewBranch(1, "PASS");
    github.ready(PARSER, 1);
    await flow.report(flow.lead, { ideaUuid: flow.ideaUuid }, PARSER, 1);
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "ready" });
    expect(await flow.told()).toEqual({ lead: [ASK(flow.branch)], person: [tooLarge, READY(PARSER)] });
    github.merge(PARSER, 1);
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "merged" });
  });

  it.each([{ connected: true }, { connected: false }])("three sets: code, a deploy without a pull request, and code (connected to GitHub: $connected)", async ({ connected }) => {
    const [DEPLOY, USE] = ["Deploy the parser", "Use the deployed parser"];
    const flow = await plan([BUILD, DEPLOY, USE], { connected, sets: [
      { title: "Parser", tasks: [BUILD] },
      { title: "Deploy", reason: "Needs the merged parser", tasks: [DEPLOY] },
      { title: "Tool", reason: "Needs the deployed parser", tasks: [USE] },
    ] });
    const { branch, lead, dev, ideaUuid, proposalUuid } = flow;
    const [build, deploy, use] = [BUILD, DEPLOY, USE].map(flow.uuidOf);
    const last = setBranchName(branch, 3);
    const waits = async (task: string) => (await dev.call("chorus_update_task", { taskUuid: task, status: "in_progress" })).text.includes("TASK_SET_WAITING");

    // ----- Set 1 fails its final review twice. Each time a fix task in the same set follows, and the others keep waiting.
    await wholeTask(flow, build, PARSER, "parser.ts", "0\n");
    for (const round of [1, 2]) {
      await flow.reviewBranch(round, "FAIL");
      expect(await flow.group()).toMatchObject({ canLeaveDraft: false, missing: ["final_review"] });
      const { tasks: [fix] } = await call<{ tasks: { uuid: string }[] }>(lead, "chorus_create_tasks", {
        projectUuid: w.projectUuid, proposalUuid,
        tasks: [{ title: `Fix ${round}`, taskSetUuid: flow.tasks.find(({ uuid }) => uuid === build)!.taskSetUuid, acceptanceCriteriaItems: [{ description: "It works" }] }],
      });
      await call(lead, "chorus_pm_assign_task", { taskUuid: fix.uuid, agentUuid: (await db.task.findUniqueOrThrow({ where: { uuid: build } })).assigneeUuid });
      await wholeTask(flow, fix.uuid, PARSER, "parser.ts", `${round}\n`);
      expect([await waits(deploy), await waits(use)]).toEqual([true, true]);
    }
    expect((await flow.reviewBranch(3, "PASS")).kind).toBe("full");
    expect(await flow.group()).toMatchObject({ taskSet: { position: 1, title: "Parser" }, tasks: { finished: 3, total: 3 }, canLeaveDraft: true });
    expect([await waits(deploy), await waits(use)]).toEqual([true, true]);
    github.ready(PARSER, 1);
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "ready" });

    // ----- After a pass, the rounds start again: a fourth verdict on the idea is round 1 of the new commits.
    deliver(build, PARSER, branch, "parser.ts", "3\n");
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "new_commits" });
    expect((await flow.reviewBranch(1, "PASS")).kind).toBe("new_commits");
    await flow.look([PARSER, 1]);
    github.merge(PARSER, 1);
    await flow.look([PARSER, 1]);
    expect(await flow.states()).toEqual({ [P1]: "merged" });

    // ----- The deploy can start now. It has no pull request, so the last set waits only for its task.
    expect([await waits(use), await waits(deploy)]).toEqual([true, false]);
    await flow.submit(deploy);
    await flow.verify(deploy);
    await flow.look([PARSER, 1]);
    expect((await flow.groups()).map(({ branch: name }) => name)).toEqual([branch]);

    // ----- The last set starts from the merged main and has a pull request and a final review of its own.
    expect(await waits(use)).toBe(false);
    deliver(use, PARSER, last, "tool.ts", "use\n");
    expect(sandbox.git(github.remote(PARSER), "show", `refs/heads/${last}:parser.ts`)).toBe("3");
    await flow.openDraft(use, PARSER, last);
    await flow.submit(use);
    expect(Object.values(await flow.reviewTask(use, 1, "PASS")).flat()).toHaveLength(1);
    await flow.verify(use);
    expect(await flow.reviewBranch(1, "PASS", last)).toMatchObject({ kind: "full", read: [{ repo: PARSER, number: 2 }] });
    expect(await flow.group(last)).toMatchObject({ taskSet: { position: 3, title: "Tool" }, canLeaveDraft: true });
    github.ready(PARSER, 2);
    await flow.look([PARSER, 2]);
    github.merge(PARSER, 2);
    await flow.look([PARSER, 2]);
    expect(await flow.states()).toEqual({ [P1]: "merged", [`${PARSER}#2`]: "merged" });
    expect(await flow.awaitsMerge()).toBe(false);
    expect(await db.ideaFinalReview.count({ where: { ideaUuid } })).toBe(5);
    const { lead: messages, person } = await flow.told();
    expect(messages.filter((message) => message === ASK(last))).toHaveLength(1);
    expect(person).toEqual([READY(PARSER), READY(PARSER), READY(PARSER, 2)]);
  });
});
