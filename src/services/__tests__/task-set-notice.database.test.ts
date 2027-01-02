// Telling the idea's owner when a later set can start and when a pull request that a set waits for was closed without merging.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import type { GitHostFailure, GitHostProvider, PullRequestFacts, PullRequestRef } from "../git-hosts/provider";
import { createWorld, isOperation, mcpTools, overlapCalls, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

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

import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { registerPublicTools } from "@/mcp/tools/public";
import * as commentService from "@/services/comment.service";
import * as notificationService from "@/services/notification.service";
import { setBranchName, suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch, removeBranchRecord, updateBranchRecord } from "@/services/idea-branches/record.service";
import { refreshSets } from "@/services/task-set-notice.service";
import * as taskSetService from "@/services/task-set.service";
import { allowSetToStart, evaluateSets } from "@/services/task-set.service";
import { createTask, createTaskBatch, deleteTask, updateTask } from "@/services/task.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `task-set-notice-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, embedded: "1", concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set_notice", APP), embedded: "", concurrent: true }] : []),
];

const WEB = "acme/web";
const API = "acme/api";
const DOCS = "acme/docs";
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const minutes = (count: number) => new Date(Date.now() + count * 60_000);
const failed = (code: GitHostFailure["code"], retryAt?: Date): GitHostFailure => ({ ok: false, code, message: code, retryAt });

const CAN_START = (position: number, title: string) => [
  `Set ${position} "${title}" can start: every task in the earlier sets is finished and the recorded PRs are merged.`,
  "Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.",
].join("\n");
const CLOSED = (link: string, position: number, title: string) =>
  `${link} was closed without merging, so set ${position} "${title}" keeps waiting.\nRecord the PR that replaces it, or change the plan.`;

describe.each(backends)("telling the idea's owner about sets on $name", { timeout: 30_000 }, ({ start, embedded, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  let homer: AgentAuthContext;
  /** Three sets with one task each, in order: Library, App, Docs. */
  let sets: string[];
  let tasks: string[];
  let refresh: typeof import("../idea-branches/refresh");
  let connections: typeof import("../git-hosts/connection.service");
  let removeHost: () => void;

  // The test host: what it says for each pull request number, and what was asked.
  const host = { answers: new Map<number, Partial<PullRequestFacts> | GitHostFailure>(), asked: [] as number[][] };
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: () => null, parsePullRequestUrl: () => null, branchUrl: (repo, name) => `https://forge.test/${repo}/${name}`,
    validateToken: () => ({ ok: true }),
    checkConnection: async () => ({ ok: true, account: "reader", tokenExpiresAt: null }),
    readPullRequests: async (_context, refs: PullRequestRef[]) => {
      host.asked.push(refs.map(({ number }) => number).sort((a, b) => a - b));
      return refs.map(({ number }) => {
        const answer = host.answers.get(number) ?? {};
        return "code" in answer ? answer : { ok: true as const, status: "open" as const, headBranch: branch, headSha: "abc", additions: 1, deletions: 2, changedFiles: 3, mergedAt: null, canMerge: true,
          hasConflict: false, changesRequested: false, approvedSha: null, reviews: [], ...answer };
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

  type TaskData = Partial<Parameters<PrismaClient["task"]["create"]>[0]["data"]>;
  const newTask = async (over: TaskData = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Task", status: "assigned", createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: homer.actorUuid, assignedAt: new Date(), ...over,
  } as never })).uuid;
  /** Changes a task without the services, so nothing is told in the background. */
  const editTask = (uuid: string, data: TaskData) => db.task.update({ where: { uuid }, data: data as never });
  const finishFirst = () => editTask(tasks[0], { status: "done", completedAt: new Date() });
  const actor = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });

  type Stored = Partial<Parameters<PrismaClient["ideaBranch"]["create"]>[0]["data"]>;
  /** A stored record of the first set, without the services. */
  async function seed(prNumber: number | null, over: Stored = {}, { repo = WEB, hostId = "github", name = branch, idea = ideaUuid } = {}) {
    const key = { ideaUuid: idea, hostId, repoKey: repo };
    const repository = await db.ideaRepository.upsert({
      where: { ideaUuid_hostId_repoKey: key }, update: {},
      create: { ...key, companyUuid: w.companyUuid, repo, url: `https://github.com/${repo}`, addedByType: "user", addedByUuid: w.person.actorUuid },
    });
    return (await db.ideaBranch.create({ data: {
      companyUuid: w.companyUuid, repositoryUuid: repository.uuid, branch: name, prNumber, prUrl: prNumber === null ? null : PR(prNumber, repo), ...over,
    } as never })).uuid;
  }
  /** What an agent reports while Chorus has no connection to the host. */
  const reported = (status: string) => ({ reportedStatus: status, reportedAt: new Date(), reportedByType: "agent", reportedByUuid: homer.actorUuid });
  /** What the host said at the last read. */
  const read = (status: string) => ({ hostStatus: status, hostReadAt: minutes(-10), hostCheckedAt: minutes(-10) });
  const editRecord = (uuid: string, data: Stored) => db.ideaBranch.update({ where: { uuid }, data: data as never });

  const notices = () => db.notification.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { id: "asc" } });
  const messages = async () => (await notices()).map(({ message }) => message);
  const comments = () => db.comment.findMany({ where: { companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid }, orderBy: { id: "asc" } });
  const turns = () => db.daemonSessionTurn.findMany({ where: { session: { companyUuid: w.companyUuid } } });
  const setRow = (index: number) => db.taskSet.findUniqueOrThrow({ where: { uuid: sets[index] } });
  const record = (uuid: string) => db.ideaBranch.findUniqueOrThrow({ where: { uuid } });
  const states = async () => (await evaluateSets(state.db as never, proposalUuid)).map(({ state }) => state);
  const tell = () => refreshSets(proposalUuid);
  const ownedBy = (agent: AgentAuthContext) => db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: agent.actorUuid } });
  /** Brings the agent online, so that a wake is stored for it. */
  async function online(agent: AgentAuthContext) {
    const place = { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
  }

  beforeEach(async () => {
    // A tick looks at the sets of every company, so nothing of the test before may be left.
    await db.taskSet.deleteMany();
    await db.gitHostConnection.deleteMany();
    await db.gitHostEnvironmentState.deleteMany();
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["developer_agent"]);
    ideaUuid = await w.newIdea({ title: "CSV export" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true } });
    branch = suggestBranchName(ideaUuid, "CSV export");
    proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
    sets = [];
    tasks = [];
    for (const [index, title] of ["Library", "App", "Docs"].entries()) {
      sets.push((await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title, reason: index ? "Needs the package" : null } })).uuid);
      tasks.push(await newTask({ title: `Build ${title}`, taskSetUuid: sets[index] }));
    }
    Object.assign(host, { answers: new Map(), asked: [] });
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(() => {
    state.db = db;
    vi.restoreAllMocks();
  });

  describe("a set that can start", () => {
    it("is told once, to the idea's creator when nobody owns the idea, with the same text as a comment from Chorus", async () => {
      await tell();
      expect(await notices()).toEqual([]);
      await finishFirst();
      const before = Date.now();
      await tell();
      const text = CAN_START(2, "App");
      expect(await notices()).toMatchObject([{
        recipientType: "user", recipientUuid: w.person.actorUuid, action: "task_set_can_start", message: text,
        entityType: "idea", entityUuid: ideaUuid, entityTitle: "CSV export", projectUuid: w.projectUuid,
        actorType: "system", actorUuid: "system", actorName: "Chorus", readAt: null,
      }]);
      expect(await comments()).toMatchObject([{ content: text, authorType: "system", authorUuid: "system" }]);
      expect((await setRow(1)).openNotifiedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect((await setRow(2)).openNotifiedAt).toBeNull();
      await tell();
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([text]);
      expect(await comments()).toHaveLength(1);
      // The open page of the idea shows the comment.
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "idea", entityUuid: ideaUuid, action: "updated" }));
    });

    it("the comment reads as written by Chorus, and no route or tool lets anybody write one", async () => {
      await finishFirst();
      await tell();
      const listed = await commentService.listComments({ companyUuid: w.companyUuid, targetType: "idea", targetUuid: ideaUuid, skip: 0, take: 10 });
      expect(listed.comments).toMatchObject([{ content: CAN_START(2, "App"), author: { type: "system", uuid: "system", name: "Chorus" } }]);
      expect(listed.comments[0].author).not.toHaveProperty("avatarSeed");
      expect((await commentService.resolveAgentOwners(listed.comments))[0].author).toEqual(SYSTEM_ACTOR);
      const tools = mcpTools((server) => registerPublicTools(server, homer));
      const shown = JSON.parse((await tools.call("chorus_get_comments", { targetType: "idea", targetUuid: ideaUuid })).text);
      expect(shown.comments).toMatchObject([{ author: { type: "system", name: "Chorus" } }]);
      await tools.call("chorus_add_comment", { targetType: "idea", targetUuid: ideaUuid, content: "Seen" });
      expect((await comments()).map(({ authorType }) => authorType)).toEqual(["system", "agent"]);
      await expect(commentService.deleteComment({ companyUuid: w.companyUuid, commentUuid: listed.comments[0].uuid, actingUserUuid: w.person.actorUuid }))
        .rejects.toThrow("Comment cannot be deleted");
    });

    it("wakes an agent that owns the idea with a mention that installed daemons show in full", async () => {
      await ownedBy(homer);
      await online(homer);
      await finishFirst();
      await tell();
      const text = CAN_START(2, "App");
      const [notice] = await notices();
      expect(notice).toMatchObject({ recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned", message: text, actorType: "system", actorName: "Chorus" });
      expect(await turns()).toMatchObject([{
        trigger: "mentioned", status: "pending", wakeNotificationUuid: notice.uuid,
        wakeContext: { notification: { action: "mentioned", message: text, entityType: "idea", entityUuid: ideaUuid, actorName: "Chorus" } },
      }]);
      expect(bus.emit).toHaveBeenCalledWith(`notification:agent:${homer.actorUuid}`, expect.objectContaining({ action: "mentioned", wakeContext: expect.anything() }));
      await tell();
      expect(await turns()).toHaveLength(1);
    });

    it("an agent that is pinned to one of its instances owns the idea as that agent, and an agent without a daemon still gets the message", async () => {
      const { uuid: instanceUuid } = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: homer.actorUuid, host: "host", cwd: "/pinned" } });
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent_instance", assigneeUuid: instanceUuid } });
      await finishFirst();
      await tell();
      expect(await notices()).toMatchObject([{ recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned" }]);
      expect(await comments()).toHaveLength(1);
    });

    it("goes to the creator when the idea's owner no longer exists", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: "00000000-0000-4000-8000-000000000000" } });
      await finishFirst();
      await tell();
      expect(await notices()).toMatchObject([{ recipientType: "user", recipientUuid: w.person.actorUuid }]);
    });

    it("goes to the agent that created the idea when nobody owns it", async () => {
      // The creator has no type column: `chorus_pm_create_idea` stores the agent there.
      await db.idea.update({ where: { uuid: ideaUuid }, data: { createdByUuid: homer.actorUuid } });
      await finishFirst();
      await tell();
      expect(await notices()).toMatchObject([{ recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned", message: CAN_START(2, "App") }]);
      expect(await comments()).toHaveLength(1);
    });

    it("is told again when it waited again and can start again, unless one of its tasks has started", async () => {
      await finishFirst();
      await tell();
      await editTask(tasks[0], { status: "in_progress" });
      await tell();
      expect((await setRow(1)).openNotifiedAt).toBeNull();
      expect(await messages()).toHaveLength(1);
      await finishFirst();
      await tell();
      expect(await messages()).toEqual([CAN_START(2, "App"), CAN_START(2, "App")]);
      expect(await comments()).toHaveLength(2);

      // A task of the set has started: it goes on, and nothing is new for the owner.
      await editTask(tasks[1], { status: "in_progress" });
      await editTask(tasks[0], { status: "in_progress" });
      await tell();
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
      expect((await setRow(1)).openNotifiedAt).not.toBeNull();
      await finishFirst();
      await tell();
      expect(await messages()).toHaveLength(2);
    });

    it("each later set is told when its turn comes, and a finished one never", async () => {
      await finishFirst();
      await editTask(tasks[1], { status: "closed" });
      await tell();
      // Set 2 is finished without ever having started, so only set 3 is new.
      expect(await states()).toEqual(["done", "done", "can_start"]);
      expect(await messages()).toEqual([CAN_START(3, "Docs")]);
    });

    it("never for the first set, a proposal without sets, or an idea without its own branch", async () => {
      await tell();
      expect(await states()).toEqual(["can_start", "waiting", "waiting"]);
      const plain = await w.newProposal([await w.newIdea()], { status: "approved" });
      await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid: plain, title: "Alone", status: "done", createdByUuid: w.person.actorUuid } });
      await refreshSets(plain);
      await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } });
      await finishFirst();
      await tell();
      await refresh.runPullRequestRefresh();
      expect(await states()).toEqual(["done", "can_start", "can_start"]);
      expect(await notices()).toEqual([]);
      expect(await comments()).toEqual([]);
      expect((await setRow(1)).openNotifiedAt).toBeNull();
    });

    it("says that a person let it start, with the name and the reason on one line and without a mention", async () => {
      const mention = `@[Homer](agent:${homer.actorUuid})`;
      await ownedBy(homer);
      await allowSetToStart(w.person, sets[1], `The merge was not recorded\nask ${mention}`);
      await vi.waitFor(async () => expect(await messages()).toEqual([`Set 2 "App" can start: person let it start. Reason: The merge was not recorded ask @Homer`]));
      await tell();
      expect(await messages()).toHaveLength(1);
      expect((await comments())[0].content).not.toContain(mention);
      // The comment wakes nobody: the only notification is the message itself.
      expect(await db.mention.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("names every repository that the idea lists without a pull request for the earlier sets", async () => {
      await finishFirst();
      await seed(1, reported("merged"));
      await seed(null, {}, { repo: API, name: "unrelated" });
      // A pull request of the set itself doesn't count for the sets before it.
      await seed(4, reported("open"), { repo: DOCS, name: setBranchName(branch, 2) });
      await tell();
      expect(await messages()).toEqual([`${CAN_START(2, "App")}\nNo PR was recorded for: ${API}, ${DOCS}. If an earlier set changed one of them, record that PR before you start.`]);
    });

    it("names no repository when each one has a merged pull request", async () => {
      await finishFirst();
      await seed(1, reported("merged"));
      await seed(2, reported("merged"), { repo: API });
      await tell();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
    });
  });

  describe("a pull request that was closed without merging", () => {
    it("is told once, with its link and the first set that it holds back", async () => {
      await finishFirst();
      const closed = await seed(7, read("closed"));
      const before = Date.now();
      await tell();
      const text = CLOSED(PR(7), 2, "App");
      expect(await notices()).toMatchObject([{ recipientUuid: w.person.actorUuid, action: "task_set_pr_closed", message: text, actorName: "Chorus", entityUuid: ideaUuid }]);
      expect(await comments()).toMatchObject([{ content: text, authorType: "system" }]);
      expect((await record(closed)).closedNotifiedAt!.getTime()).toBeGreaterThanOrEqual(before);
      await tell();
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([text]);
    });

    it("is kept for an agent whose daemon is away, and names no pull request that could end it: the closed one is the news", async () => {
      await ownedBy(homer);
      await online(homer);
      await db.daemonConnection.updateMany({ where: { agentUuid: homer.actorUuid }, data: { status: "offline" } });
      await finishFirst();
      await seed(7, read("closed"));
      await tell();
      expect(await messages()).toEqual([CLOSED(PR(7), 2, "App")]);
      expect(await db.missedWake.findMany({ where: { companyUuid: w.companyUuid } })).toMatchObject([
        { agentUuid: homer.actorUuid, itemType: "idea", itemUuid: ideaUuid, state: "waiting", openPullRequests: [] },
      ]);
    });

    it("is not told while a newer pull request of the repository is open, nor when a newer one is merged", async () => {
      await finishFirst();
      await seed(7, read("closed"));
      const newer = await seed(8, read("open"));
      await tell();
      expect(await notices()).toEqual([]);
      await editRecord(newer, read("merged"));
      await tell();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
    });

    it("is told again when it was opened again and closed again", async () => {
      await finishFirst();
      const uuid = await seed(7, read("closed"));
      await tell();
      await editRecord(uuid, read("open"));
      await tell();
      expect((await record(uuid)).closedNotifiedAt).toBeNull();
      expect(await messages()).toHaveLength(1);
      await editRecord(uuid, read("closed"));
      await tell();
      expect(await messages()).toEqual([CLOSED(PR(7), 2, "App"), CLOSED(PR(7), 2, "App")]);
    });

    it("a record that is pointed to another pull request forgets that it was told", async () => {
      await finishFirst();
      const uuid = await seed(7, read("closed"));
      await tell();
      await updateBranchRecord(w.person, ideaUuid, uuid, { pullRequestUrl: PR(9), status: "closed" });
      await vi.waitFor(async () => expect(await messages()).toEqual([CLOSED(PR(7), 2, "App"), CLOSED(PR(9), 2, "App")]));
    });

    it("names the next set that still waits, and is not told for a set that a person let start", async () => {
      await finishFirst();
      await seed(1, reported("merged"));
      await tell();
      await editTask(tasks[1], { status: "in_progress" });
      const closed = await seed(7, read("closed"), { name: setBranchName(branch, 2) });
      await tell();
      expect(await messages()).toEqual([CAN_START(2, "App"), CLOSED(PR(7), 3, "Docs")]);

      await editRecord(closed, { closedNotifiedAt: null });
      await db.taskSet.update({ where: { uuid: sets[2] }, data: { allowedAt: new Date(), allowedByUuid: w.person.actorUuid, allowedReason: "Not needed" } });
      await tell();
      expect((await messages()).slice(2)).toEqual([`Set 3 "Docs" can start: person let it start. Reason: Not needed`]);
    });

    it("two changes that are found at the same time are both told, each once", async () => {
      await finishFirst();
      await seed(1, reported("merged"));
      await editTask(tasks[1], { status: "in_progress" });
      await seed(7, read("closed"), { name: setBranchName(branch, 2) });
      await Promise.all([tell(), tell()]);
      expect((await messages()).sort()).toEqual([CLOSED(PR(7), 3, "Docs"), CAN_START(2, "App")].sort());
      expect((await comments()).map(({ content }) => content).sort()).toEqual((await messages()).sort());
    });
  });

  describe("exactly once", () => {
    it("when several runs find the same change at the same moment", async () => {
      await ownedBy(homer);
      await online(homer);
      await finishFirst();
      await seed(7, read("closed"), { repo: API });
      await seed(1, read("merged"));
      await Promise.all([tell(), tell(), tell(), refresh.runPullRequestRefresh()]);
      expect(await messages()).toEqual([CLOSED(PR(7, API), 2, "App")]);
      expect(await comments()).toHaveLength(1);
      expect(await turns()).toHaveLength(1);
    });

    it.runIf(concurrent)("a second run waits for the first, which has written the notification, and then sends nothing", async () => {
      await finishFirst();
      const [first, second] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, tell, { after: isOperation("Notification", "create") }, tell,
      ).finally(() => { state.db = db; });
      expect(first.error).toBeUndefined();
      expect(second.error).toBeUndefined();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
      expect(await comments()).toHaveLength(1);
    });

    it("a server that stops before the commit has saved nothing, and the next pass of the timer sends the message", async () => {
      await ownedBy(homer);
      await online(homer);
      await finishFirst();
      // The comment is the last write of the transaction.
      vi.spyOn(commentService, "createSystemCommentInTx").mockRejectedValueOnce(new Error("The server stopped"));
      await expect(tell()).rejects.toThrow("The server stopped");
      expect(await notices()).toEqual([]);
      expect(await turns()).toEqual([]);
      expect(await comments()).toEqual([]);
      expect((await setRow(1)).openNotifiedAt).toBeNull();
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
      expect(await turns()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
    });

    it("a commit that fails after the last write has saved nothing and announces nothing, and the next pass sends the message", async () => {
      await finishFirst();
      // Every transaction runs to its end and then fails, as when the connection is lost at the commit.
      state.db = new Proxy(db, { get: (client, key) => (key !== "$transaction" ? Reflect.get(client, key) : (run: (tx: unknown) => Promise<unknown>) =>
        client.$transaction(async (tx) => { await run(tx); throw new Error("The commit failed"); })) });
      await expect(tell()).rejects.toThrow("The commit failed");
      state.db = db;
      expect(await notices()).toEqual([]);
      expect(await comments()).toEqual([]);
      expect((await setRow(1)).openNotifiedAt).toBeNull();
      // No page is told about a comment that doesn't exist.
      expect(bus.emitChange).not.toHaveBeenCalled();
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
      expect(await comments()).toHaveLength(1);
    });

    it("a server that stops after the commit has saved everything, and the next pass sends nothing", async () => {
      await ownedBy(homer);
      await online(homer);
      await finishFirst();
      bus.emit.mockImplementationOnce(() => { throw new Error("The server stopped"); });
      await tell();
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
      expect(await turns()).toHaveLength(1);
      expect(await comments()).toHaveLength(1);
      expect((await setRow(1)).openNotifiedAt).not.toBeNull();
    });

    it("saves nothing while the owner can't see the project, and sends the message once they can", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { createdByUuid: w.outsider.actorUuid } });
      await finishFirst();
      await tell();
      expect(await notices()).toEqual([]);
      expect(await comments()).toEqual([]);
      expect((await setRow(1)).openNotifiedAt).toBeNull();
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      await tell();
      expect(await notices()).toMatchObject([{ recipientUuid: w.outsider.actorUuid, message: CAN_START(2, "App") }]);
    });

    it("sends the text that holds inside the lock when it changed after the first look", async () => {
      await finishFirst();
      const send = notificationService.createNotificationInCommit;
      // Between the first look and the lock, the idea gets a repository without a pull request.
      vi.spyOn(notificationService, "createNotificationInCommit").mockImplementationOnce(async (...args) => {
        await seed(null, {}, { repo: API, name: "unrelated" });
        return send(...args);
      });
      await tell();
      expect(await messages()).toEqual([`${CAN_START(2, "App")}\nNo PR was recorded for: ${API}. If an earlier set changed one of them, record that PR before you start.`]);
      expect(await comments()).toHaveLength(1);
    });

    it("sends nothing to an owner who was replaced after the first look, and the new owner gets the message", async () => {
      await finishFirst();
      const send = notificationService.createNotificationInCommit;
      vi.spyOn(notificationService, "createNotificationInCommit").mockImplementationOnce(async (...args) => {
        await ownedBy(homer);
        return send(...args);
      });
      await tell();
      expect(await notices()).toMatchObject([{ recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned" }]);
    });
  });

  describe("after a change", () => {
    it("the agent that finishes the last task of a set is told as the idea's owner", async () => {
      await ownedBy(homer);
      await editTask(tasks[0], { status: "in_progress" });
      await updateTask(tasks[0], { status: "to_verify" }, actor(homer), "in_progress");
      expect(await notices()).toEqual([]);
      await db.acceptanceCriterion.create({ data: { taskUuid: tasks[0], description: "Works", status: "passed" } });
      await updateTask(tasks[0], { status: "done" }, actor(w.person), "to_verify");
      await vi.waitFor(async () => expect(await notices()).toMatchObject([{ recipientType: "agent", recipientUuid: homer.actorUuid, action: "mentioned", actorType: "system" }]));
    });

    it("the agent that records the merge is told, although it caused the change itself", async () => {
      await ownedBy(homer);
      await finishFirst();
      await recordBranch(homer, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(1), status: "open" });
      await tell();
      expect(await notices()).toEqual([]);
      await recordBranch(homer, { ideaUuid }, { repository: WEB, branch, status: "merged" });
      await vi.waitFor(async () => expect(await notices()).toMatchObject([{ recipientUuid: homer.actorUuid, message: CAN_START(2, "App"), actorName: "Chorus" }]));
    });

    it("a task that is reopened makes the set wait again, and a deleted task and a removed record let it start", async () => {
      await finishFirst();
      await tell();
      await updateTask(tasks[0], { status: "in_progress" }, actor(w.person), "done");
      await vi.waitFor(async () => expect((await setRow(1)).openNotifiedAt).toBeNull());
      await deleteTask(tasks[0]);
      await vi.waitFor(async () => expect(await messages()).toHaveLength(2));

      const open = await seed(3, reported("open"));
      await editTask(tasks[1], { status: "open" });
      await tell();
      expect((await setRow(1)).openNotifiedAt).toBeNull();
      await removeBranchRecord(w.person, ideaUuid, open);
      await vi.waitFor(async () => expect(await messages()).toHaveLength(3));
    });
  });

  describe("after a new task", () => {
    const added = (title: string, index: number) => ({
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title, taskSetUuid: sets[index], createdByUuid: w.person.actorUuid,
    });

    it.each<[string, () => Promise<unknown>]>([
      ["one task", () => createTask(added("More", 0))],
      ["a batch", () => createTaskBatch([{ ...added("More", 0), acceptanceCriteriaItems: [{ description: "Works" }] }])],
    ])("%s in an earlier set makes the next set wait again at once, and it is told again when it can start", async (_name, add) => {
      await finishFirst();
      await tell();
      expect((await setRow(1)).openNotifiedAt).not.toBeNull();
      await add();
      await vi.waitFor(async () => expect((await setRow(1)).openNotifiedAt).toBeNull());
      await db.task.updateMany({ where: { proposalUuid, title: "More" }, data: { status: "closed" } });
      await tell();
      expect(await messages()).toEqual([CAN_START(2, "App"), CAN_START(2, "App")]);
    });

    it("only a task in a set starts the work for the sets: a design task and a quick task don't", async () => {
      const refresh = vi.spyOn(taskSetService, "loadNotifiedSets");
      await createTask(added("Last", 2));
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      await createTask({ ...added("Design", 0), taskSetUuid: null, isDesign: true });
      await createTask({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Quick", createdByUuid: w.person.actorUuid });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  describe("the pass on the timer of the pull request check", () => {
    /** Connects the workspace, which watches its pull requests from now on: records from before that start without a message. */
    const connect = async () => {
      await connections.setGitHostConnection({ ...w.person, workspaceAdmin: true } as AuthContext, "forge", { token: "secret-token" }, new AbortController().signal);
      await connections.noteWatchStart(w.companyUuid, "forge");
    };
    const forgeRecord = (prNumber: number, over: Stored = {}, repo = WEB) => seed(prNumber, over, { repo, hostId: "forge" });

    it("runs for a company without a connection to a Git host, where the report of an agent counts", async () => {
      await finishFirst();
      const uuid = await forgeRecord(1, reported("open"));
      await refresh.runPullRequestRefresh();
      expect(await notices()).toEqual([]);
      await editRecord(uuid, reported("merged"));
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
      expect(host.asked).toEqual([]);
    });

    it("doesn't load a proposal whose later sets have no unfinished task, also while a pull request is open, and loads it again when one of them is reopened", async () => {
      await connect();
      await finishFirst();
      const closed = await forgeRecord(2, read("closed"), API);
      host.answers.set(2, { status: "closed" });
      // The second set's own pull request is still open, so the set isn't done.
      await seed(3, read("open"), { hostId: "forge", name: setBranchName(branch, 2) });
      host.answers.set(3, { headBranch: setBranchName(branch, 2) });
      await editTask(tasks[1], { status: "done" });
      await editTask(tasks[2], { status: "closed" });
      expect(await states()).toEqual(["in_progress", "waiting", "done"]);
      expect(await taskSetService.findUnfinishedSets(state.db as never, w.companyUuid)).toEqual([]);
      await refresh.runPullRequestRefresh();
      // The regular check reads the open pull request. Nobody reads the closed one again, and nothing is told: no task can still start.
      expect(host.asked).toEqual([[3]]);
      expect(await notices()).toEqual([]);

      await editTask(tasks[1], { status: "in_progress" });
      expect(await taskSetService.findUnfinishedSets(state.db as never, w.companyUuid)).toEqual([{ proposalUuid, heldBackBy: [closed] }]);
      host.asked = [];
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[2, 3]]);
      expect(await messages()).toEqual([CLOSED(PR(2, API), 2, "App")]);
    });

    it("reads every pull request that holds back a set, once in a tick: one reported as merged, and a closed one", async () => {
      await connect();
      await finishFirst();
      await forgeRecord(1, { ...read("open"), ...reported("merged") });
      await forgeRecord(2, read("closed"), API);
      // A closed pull request of a finished idea holds nothing back, so nobody reads it again.
      const finished = await w.newIdea();
      await db.idea.update({ where: { uuid: finished }, data: { status: "closed" } });
      await seed(9, read("closed"), { hostId: "forge", idea: finished, name: "other" });
      host.answers.set(2, { status: "closed" });
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 2]]);
      expect(await messages()).toEqual([CLOSED(PR(2, API), 2, "App")]);
      // The report doesn't count while the host can be read.
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
    });

    it("a closed pull request that is opened again and merged lets the set start", async () => {
      await connect();
      await finishFirst();
      const uuid = await forgeRecord(2, read("closed"));
      host.answers.set(2, { status: "closed" });
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CLOSED(PR(2), 2, "App")]);
      host.answers.set(2, { status: "open" });
      await refresh.runPullRequestRefresh();
      expect(await record(uuid)).toMatchObject({ hostStatus: "open", closedNotifiedAt: null });
      expect(await messages()).toHaveLength(1);
      host.answers.set(2, { status: "merged" });
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CLOSED(PR(2), 2, "App"), CAN_START(2, "App")]);
      host.asked = [];
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([]);
      expect(await messages()).toHaveLength(2);
    });

    it("a close that an agent heard of because it created the idea is told to the idea's person as well", async () => {
      await connect();
      await db.agent.update({ where: { uuid: homer.actorUuid }, data: { ownerUuid: w.person.actorUuid } });
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: null, assigneeUuid: null, createdByUuid: homer.actorUuid } });
      await forgeRecord(2);
      host.answers.set(2, { status: "closed" });
      for (let pass = 0; pass < 2; pass++) await refresh.runPullRequestRefresh();
      expect((await notices()).map(({ recipientUuid, message }) => [recipientUuid, message])).toEqual([
        [homer.actorUuid, CLOSED(PR(2), 2, "App")], [w.person.actorUuid, expect.stringContaining("- Closed without a merge")],
      ]);
    });

    it("a check that fails after an agent reported the merge keeps the set waiting until a check succeeds", async () => {
      await connect();
      await finishFirst();
      await forgeRecord(1, { ...read("open"), ...reported("merged") });
      host.answers.set(1, failed("timeout"));
      await refresh.runPullRequestRefresh();
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
      expect(await notices()).toEqual([]);
      host.answers.set(1, { status: "merged" });
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
    });

    it("when the host refuses the token, the report counts and the set can start", async () => {
      await connect();
      await finishFirst();
      await forgeRecord(1, { ...read("open"), ...reported("merged") });
      host.answers.set(1, failed("auth"));
      await refresh.runPullRequestRefresh();
      expect(await messages()).toEqual([CAN_START(2, "App")]);
    });

    it("doesn't ask a host that is paused after a rate limit", async () => {
      await connect();
      await finishFirst();
      await forgeRecord(1, read("open"));
      await forgeRecord(2, read("closed"), API);
      for (const number of [1, 2]) host.answers.set(number, failed("rate_limited", minutes(20)));
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 2]]);
      await refresh.runPullRequestRefresh();
      expect(host.asked).toEqual([[1, 2]]);
      // What is known is still told: the pull request was closed at the last read.
      expect(await messages()).toEqual([CLOSED(PR(2, API), 2, "App")]);
    });

    /** A second company with two sets, of which the second can start. */
    async function otherCompany() {
      const other = await createWorld(db);
      const otherIdea = await other.newIdea({ title: "Other" });
      await db.idea.update({ where: { uuid: otherIdea }, data: { useFeatureBranch: true } });
      const otherProposal = await other.newProposal([otherIdea], { status: "approved" });
      for (const position of [1, 2]) {
        const { uuid } = await db.taskSet.create({ data: { companyUuid: other.companyUuid, proposalUuid: otherProposal, position, title: `Set ${position}`, reason: position > 1 ? "Later" : null } });
        await db.task.create({ data: { companyUuid: other.companyUuid, projectUuid: other.projectUuid, proposalUuid: otherProposal, title: "Task", status: position === 1 ? "done" : "open", createdByUuid: other.person.actorUuid, taskSetUuid: uuid } });
      }
      return other.companyUuid;
    }
    const messagesOf = async (companyUuid: string) => (await db.notification.findMany({ where: { companyUuid } })).map(({ message }) => message);

    it("a proposal whose message can't be saved doesn't stop the next one", async () => {
      await finishFirst();
      const other = await otherCompany();
      const real = commentService.createSystemCommentInTx;
      vi.spyOn(commentService, "createSystemCommentInTx").mockImplementation(async (tx, params, projectUuid) => {
        if (params.targetUuid === ideaUuid) throw new Error("Unreadable");
        return real(tx, params, projectUuid);
      });
      await refresh.runPullRequestRefresh();
      expect(await messagesOf(other)).toEqual([CAN_START(2, "Set 2")]);
      expect(await notices()).toEqual([]);
    });

    it("a company whose sets can't be read doesn't stop the next one", async () => {
      await finishFirst();
      const companies = [w.companyUuid, await otherCompany()];
      // The order of the companies isn't fixed, so the first one that is looked at fails.
      const real = taskSetService.findUnfinishedSets;
      let unreadable: string | undefined;
      vi.spyOn(taskSetService, "findUnfinishedSets").mockImplementation(async (client, companyUuid) => {
        unreadable ??= companyUuid;
        if (companyUuid === unreadable) throw new Error("Unreadable");
        return real(client, companyUuid);
      });
      await refresh.runPullRequestRefresh();
      expect(companies).toContain(unreadable);
      const [readable] = companies.filter((uuid) => uuid !== unreadable);
      expect(await messagesOf(unreadable!)).toEqual([]);
      expect(await messagesOf(readable)).toHaveLength(1);
    });
  });
});
