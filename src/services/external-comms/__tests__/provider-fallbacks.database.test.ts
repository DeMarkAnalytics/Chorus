import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { createRequest } from "@/services/approval-request.service";
import { createComment } from "@/services/comment.service";
import { startPostgresDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { refreshPullRequestWatch } from "@/services/pull-request-watch.service";
import type { AgentAuthContext } from "@/types/auth";
import { drainAdminRelays } from "../admin-relay";
import { deliveryProvider, workspaceProviders } from "../delivery";
import { InboundQueue } from "../inbound";
import { chooseProvider, postExternal, requireDirectMessageAccess, type ExternalAudit } from "../outbound";
import {
  ReplayRateLimited, wasRejected, type ExternalChannelProvider, type ExternalMessage, type ProviderCapabilities, type SendRequest, type SentMessage,
} from "../provider";
import { slackModule } from "../providers/slack";
import { registerProviderModule } from "../registry";
import { createInboundRouter } from "../routing";
import type { CommonSettings } from "../settings";
import { drainUserNotices } from "../user-notices";
import { enqueuePendingSummaries } from "../user-notices-enqueue";
import { InboundWorker } from "../worker";
import { PRODUCT_NAME } from "@/lib/brand";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const PLAIN = "plain";
const DAY_MS = 86_400_000;
const plainSettings: Partial<CommonSettings> = {};
const { commonSettings: readSettings } = slackModule;
// Registered after Slack, so Chorus prefers Slack.
registerProviderModule({
  ...slackModule, id: PLAIN, displayName: "Plain Chat",
  commonSettings: values => ({ ...readSettings(values), enabled: false, companyUuid: undefined, ...plainSettings }),
});

// A platform with none of the optional features, whose IDs are not numbers and whose direct messages have no telling prefix.
describe.skipIf(!databaseUrl)("providers other than Slack", () => {
  let db: PrismaClient;
  let database: ReturnType<typeof startPostgresDatabase> | undefined;
  let companyUuid: string;
  let projectUuid: string;
  let adminUuid: string;
  let agentUuid: string;
  let taskUuid: string;
  let channel: string;
  let send: ReturnType<typeof vi.fn<(request: SendRequest) => Promise<SentMessage>>>;
  let provider: ExternalChannelProvider;
  let capabilities: ProviderCapabilities;
  let nextId = 0;
  const queue = new InboundQueue(PLAIN);
  const plainUser = "plain-user";
  const slackUser = "UBOTH";

  const messageId = () => "m" + Date.now() + "-" + String(++nextId).padStart(6, "0");
  const taskUrl = () => `https://chorus.example.test/projects/${projectUuid}/tasks/${taskUuid}?tab=activity`;
  const sent = () => send.mock.calls.map(([request]) => request);
  const texts = () => sent().map(request => request.text);

  beforeAll(async () => {
    database = startPostgresDatabase(databaseUrl!, "provider_fallbacks", `provider-fallbacks-${process.pid}`);
    ({ db } = await database);
    state.db = db;
  }, 60_000);

  beforeEach(async () => {
    channel = "room-" + randomUUID();
    companyUuid = (await db.company.create({ data: { name: "Provider fallbacks" } })).uuid;
    adminUuid = (await db.user.create({ data: { companyUuid, oidcSub: "plain", name: "Admin", workspaceAdmin: true } })).uuid;
    await link(PLAIN, plainUser);
    projectUuid = (await db.project.create({ data: { companyUuid, name: "Fallbacks" } })).uuid;
    agentUuid = (await db.agent.create({ data: { companyUuid, name: "Bob", ownerUuid: adminUuid } })).uuid;
    taskUuid = (await db.task.create({ data: {
      companyUuid, projectUuid, title: "Item", assigneeType: "agent", assigneeUuid: agentUuid, createdByUuid: agentUuid,
    } })).uuid;
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    vi.stubEnv("PENDING_DIGEST_HOUR", "0");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
    Object.assign(plainSettings, { enabled: true, companyUuid, adminUser: plainUser, defaultDmEntity: "task:" + taskUuid });
    capabilities = { directMessageThreads: false, agentIdentity: false, sendReceipts: false, maxTextLength: 2_000 };
    send = vi.fn(async () => ({ channel, ts: messageId() }));
    provider = {
      id: PLAIN, send, capabilities,
      text: {
        body: text => text.replace(/@\[([^\]]*)\]\([^)]*\)/g, "@$1"), literal: text => text, literalWithoutLinks: text => text,
        bold: text => `<b>${text}</b>`, italic: text => `<i>${text}</i>`, quote: text => `| ${text}`,
        link: (url, label) => `${label} (${url})`, errorMark: "(!)",
      },
      idProblem: () => undefined,
      isDirectMessage: async () => true,
      messageTime: id => new Date(Number(id.slice(1).split("-")[0])),
      positionAt: date => "m" + +date,
      read: async () => ({ messages: [] }), readInbound: async () => ({ messages: [] }),
      connect: async () => {}, disconnect: async () => {}, configure: () => {},
      openDirectMessage: async () => channel,
      permalink: async (_channel, id) => "https://plain.test/" + id,
      subscribe: request => queue.subscribe(request),
      onInbound: () => () => {}, health: () => ({ connected: true }),
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const key of Object.keys(plainSettings)) Reflect.deleteProperty(plainSettings, key);
  });
  afterAll(async () => { await (await database?.catch(() => undefined))?.stop(); }, 60_000);

  function link(provider: string, externalUser: string) {
    return db.externalUserIdentity.create({ data: { provider, companyUuid, userUuid: adminUuid, externalUser } });
  }
  async function enableSlack() {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
    await link("slack", slackUser);
  }
  function mention(text: string, replyToCommentUuid?: string, target = `[Admin](user:${adminUuid})`) {
    return createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: agentUuid,
      content: `@${target} ${text}`, replyToCommentUuid,
    });
  }
  async function raise(question = "Go?") {
    return (await createRequest({
      companyUuid, actor: { type: "agent", uuid: agentUuid }, targetType: "task", targetUuid: taskUuid, question,
      options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], addressees: [{ type: "user", uuid: adminUuid }],
    })).request;
  }
  async function raiseEarlier(question?: string) {
    const { uuid } = await raise(question);
    await db.approvalRequest.update({ where: { uuid }, data: { createdAt: new Date(Date.now() - 2 * DAY_MS) } });
    await db.externalUserNotice.deleteMany({ where: { companyUuid } });
  }
  const delivery = async () => deliveryProvider(prisma, companyUuid, adminUuid, await workspaceProviders(prisma, companyUuid));
  const relays = () => db.externalAdminRelay.findMany({ where: { companyUuid }, orderBy: { position: "asc" } });
  const notices = () => db.externalUserNotice.findMany({ where: { companyUuid } });
  const drainRelays = () => drainAdminRelays(provider, () => true);
  const drainNotices = () => drainUserNotices(provider, () => true);
  async function makeDue() {
    const due = { where: { companyUuid, nextAttemptAt: { not: null } }, data: { nextAttemptAt: new Date(0) } };
    await db.externalAdminRelay.updateMany(due);
    await db.externalUserNotice.updateMany(due);
    await db.externalInboundEvent.updateMany({
      where: { channel, feedbackRetryAt: { not: null } }, data: { feedbackRetryAt: new Date(0) },
    });
  }
  const incoming = (text: string, thread?: string): ExternalMessage => ({
    channel, thread, ts: messageId(), originalAt: new Date(), user: plainUser, directMessage: true, text, raw: {},
  });
  const router = () => createInboundRouter(provider, 14 * DAY_MS);
  const flush = () => queue.flushFeedback(send, () => true, error => wasRejected(provider, error));
  async function receive(text: string, thread?: string) {
    await queue.persist(incoming(text, thread));
    await queue.drain(router(), [], () => true);
    await flush();
  }
  const inboundComments = async () => (await db.comment.findMany({
    where: { companyUuid, content: { contains: "~~~external-comms" } }, orderBy: { createdAt: "asc" },
  }));
  const eligible = (content: string) => content.includes('"approvalEligible":true');

  describe("a pull request that can be merged", () => {
    const sha = "a".repeat(40);
    let ideaUuid: string;
    let branchUuid: string;
    beforeEach(async () => {
      vi.stubEnv("CHORUS_USE_PGLITE", "");
      ideaUuid = (await db.idea.create({ data: { companyUuid, projectUuid, title: "CSV export", createdByUuid: adminUuid } })).uuid;
      await db.task.update({ where: { uuid: taskUuid }, data: { ideaUuid } });
      const repository = { companyUuid, ideaUuid, hostId: "github", repoKey: "acme/web", repo: "acme/web", url: "https://github.com/acme/web", addedByType: "user", addedByUuid: adminUuid };
      branchUuid = (await db.ideaBranch.create({ data: {
        companyUuid, repositoryUuid: (await db.ideaRepository.create({ data: repository })).uuid, branch: "csv", prNumber: 418, prUrl: "https://github.com/acme/web/pull/418",
        hostStatus: "approved", hostReadAt: new Date(), headSha: sha, approvedSha: sha, canMerge: true,
        tasks: { create: { taskUuid } }, watches: { create: { startedAt: new Date(), approvedToldSha: sha } },
      } })).uuid;
    });
    const editWatch = (data: object) => db.pullRequestWatch.update({ where: { branchUuid }, data });
    const isSent = async () => {
      await drainNotices();
      expect(await notices()).toMatchObject([{ nextAttemptAt: null }]);
      return texts().length > 0;
    };

    it("is one message with the link to it, once for each commit", async () => {
      await refreshPullRequestWatch(ideaUuid);
      await refreshPullRequestWatch(ideaUuid);
      expect(await notices()).toMatchObject([{ kind: "pull_request_ready", refKey: `${branchUuid}:${sha}`, userUuid: adminUuid, provider: PLAIN }]);
      await drainNotices();
      await drainNotices();
      expect(texts()).toEqual([
        "PR #418 in acme/web (https://github.com/acme/web/pull/418) can be merged.\n\n"
          + `Idea: CSV export (https://chorus.example.test/projects/${projectUuid}/dashboard/${ideaUuid})\n\nOpen the Pending page (https://chorus.example.test/pending)`,
      ]);
      const [notice] = await notices();
      await receive("Merge it", notice.ts!);
      expect((await inboundComments())[0].content).toContain("Reply to the Plain Chat message about a pull request that can be merged. It does not approve or merge anything.");
      const next = "b".repeat(40);
      await db.ideaBranch.update({ where: { uuid: branchUuid }, data: { headSha: next, approvedSha: next } });
      await refreshPullRequestWatch(ideaUuid);
      expect(await notices()).toHaveLength(2);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["it was merged", () => editWatch({ readySha: null, readySince: null })],
      ["a newer commit is ready", () => editWatch({ readySha: "b".repeat(40) })],
      ['"Not now" was chosen', () => editWatch({ hiddenSha: sha, hiddenByUuid: adminUuid })],
      ["the person turned the setting off", () => db.notificationPreference.create({ data: { companyUuid, ownerType: "user", ownerUuid: adminUuid, pullRequests: false } })],
      ["the record was removed", () => db.ideaBranch.delete({ where: { uuid: branchUuid } })],
    ])("isn't sent any more when %s in the meantime", async (_name, change) => {
      await refreshPullRequestWatch(ideaUuid);
      await change();
      expect(await isSent()).toBe(false);
    });

    it('is still sent when somebody else chose "Not now" before', async () => {
      await refreshPullRequestWatch(ideaUuid);
      await editWatch({ hiddenSha: sha, hiddenByUuid: randomUUID() });
      expect(await isSent()).toBe(true);
    });

    it("isn't queued when the setting is off already", async () => {
      await db.notificationPreference.create({ data: { companyUuid, ownerType: "user", ownerUuid: adminUuid, pullRequests: false } });
      await refreshPullRequestWatch(ideaUuid);
      expect(await notices()).toEqual([]);
      expect(await db.pullRequestWatch.findUnique({ where: { branchUuid } })).toMatchObject({ readySha: sha, readyToldSha: sha });
    });
  });

  describe("which provider reaches a person", () => {
    it("is the first one that is enabled, serves the workspace and is linked", async () => {
      expect(await delivery()).toEqual({ provider: PLAIN, externalUser: plainUser });
      await enableSlack();
      expect(await delivery()).toEqual({ provider: "slack", externalUser: slackUser });
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", randomUUID());
      expect(await delivery()).toEqual({ provider: PLAIN, externalUser: plainUser });
      plainSettings.enabled = false;
      expect(await delivery()).toBeUndefined();
    });

    it("is the same one for a mention, a request and the daily summary, and no other", async () => {
      await enableSlack();
      await raiseEarlier();
      await mention("Hi");
      await raise("Now?");
      await enqueuePendingSummaries(new Date());
      expect(await relays()).toMatchObject([{ provider: "slack", externalUser: slackUser }]);
      expect((await notices()).map(({ provider, kind }) => [provider, kind]).sort())
        .toEqual([["slack", "approval_request"], ["slack", "pending_summary"]]);

      vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
      await enqueuePendingSummaries(new Date());
      await mention("Again");
      expect(await notices()).toHaveLength(2);
      expect((await relays()).map(relay => relay.provider)).toEqual(["slack", PLAIN]);
    });

    it("also applies to the admin that External comms stands for", async () => {
      const actor = await db.agent.create({ data: { companyUuid, name: "External comms", builtInKind: "external_comms" } });
      await mention("Hi", undefined, `[External comms](agent:${actor.uuid})`);
      await drainRelays();
      expect(texts()).toEqual([expect.stringContaining("@External comms Hi")]);
      plainSettings.adminUser = "someone-else";
      await mention("Hi", undefined, `[External comms](agent:${actor.uuid})`);
      expect(await relays()).toHaveLength(1);
    });

    it("still sends a queued External comms mention when its provider is switched off during the run", async () => {
      const actor = await db.agent.create({ data: { companyUuid, name: "External comms", builtInKind: "external_comms" } });
      await mention("Hi", undefined, `[External comms](agent:${actor.uuid})`);
      let checks = 0;
      await drainAdminRelays(provider, () => {
        if (++checks === 1) plainSettings.enabled = false;
        return true;
      });
      expect(texts()).toEqual([expect.stringContaining("@External comms Hi")]);
    });

    it("is the provider of the question also when the answer cannot continue there", async () => {
      await enableSlack();
      await db.externalPost.create({ data: {
        provider: PLAIN, channel, ts: "m0", companyUuid, agentUuid, entityType: "task", entityUuid: taskUuid,
      } });
      await queue.persist({ ...incoming("In a channel?", "m0"), directMessage: false });
      await queue.drain(router(), [], () => true);
      const [question] = await inboundComments();
      expect(await mention("Fine", question.uuid)).toMatchObject({ replyToCommentUuidUsed: false });
      expect(await relays()).toMatchObject([{ provider: PLAIN, externalUser: plainUser, channel: null, thread: null }]);
    });

    it("is the provider of the question for an answer, while that provider is on", async () => {
      await enableSlack();
      await receive("How is it going?");
      const [question] = await inboundComments();
      expect(await mention("Fine", question.uuid)).toMatchObject({ replyToCommentUuidUsed: true });
      expect(await relays()).toMatchObject([{ provider: PLAIN, externalUser: plainUser, channel }]);
      plainSettings.enabled = false;
      expect(await mention("Fine", question.uuid)).toMatchObject({ replyToCommentUuidUsed: false });
      expect((await relays())[1]).toMatchObject({ provider: "slack", externalUser: slackUser, channel: null });
    });
  });

  describe("when the settings code of another provider throws", () => {
    beforeEach(() => { vi.spyOn(slackModule, "commonSettings").mockImplementation(() => { throw new Error("broken"); }); });
    afterEach(() => { vi.restoreAllMocks(); });

    it("still stores comments and requests, and sends them through the working provider", async () => {
      await link("slack", slackUser);
      const { uuid } = await createComment({
        companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: agentUuid, content: "No mention",
      });
      expect(await db.comment.findUnique({ where: { uuid } })).toMatchObject({ content: "No mention" });
      await mention("Hi");
      await raise("Go on?");
      expect(await relays()).toMatchObject([{ provider: PLAIN, externalUser: plainUser }]);
      expect(await notices()).toMatchObject([{ provider: PLAIN, kind: "approval_request" }]);
      await drainRelays();
      await drainNotices();
      expect(texts()).toEqual([expect.stringContaining("Hi"), expect.stringContaining("Go on?")]);
    });

    it("still stores comments and requests when no other provider is on", async () => {
      plainSettings.enabled = false;
      const { uuid } = await mention("Hi");
      expect(await db.comment.count({ where: { uuid } })).toBe(1);
      await expect(raise()).resolves.toMatchObject({ question: "Go?" });
      expect([await relays(), await notices()]).toEqual([[], []]);
    });

    it("still queues the daily summary", async () => {
      await raiseEarlier();
      await enqueuePendingSummaries(new Date());
      expect(await notices()).toMatchObject([{ provider: PLAIN, kind: "pending_summary" }]);
    });

    it("does not tell a tool call that everything is switched off", async () => {
      expect((await chooseProvider(companyUuid)).id).toBe(PLAIN);
      plainSettings.enabled = false;
      await expect(chooseProvider(companyUuid)).rejects.toThrow("The settings of Slack could not be read");
    });
  });

  describe("which provider a tool call uses", () => {
    const chosen = async (requested?: string) => (await chooseProvider(companyUuid, requested)).id;

    it("is the only enabled one, or the requested one", async () => {
      expect(await chosen()).toBe(PLAIN);
      expect(await chosen("slack")).toBe("slack");
      await expect(chosen("nope")).rejects.toThrow("Unknown provider. Set provider to one of: slack, plain");
      plainSettings.enabled = false;
      await expect(chosen()).rejects.toThrow("External communications is disabled");
    });

    it("must be named when more than one is enabled for the workspace", async () => {
      await enableSlack();
      await expect(chosen()).rejects.toThrow("More than one provider is enabled. Set provider to one of: slack, plain");
      expect(await chosen(PLAIN)).toBe(PLAIN);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", randomUUID());
      expect(await chosen()).toBe(PLAIN);
      plainSettings.companyUuid = randomUUID();
      await expect(chosen()).rejects.toThrow("External communications is unavailable in this workspace");
    });
  });

  describe("without threads in direct messages", () => {
    it("starts every message on its own, with the item and how to reply", async () => {
      await receive("A question first");
      const [question] = await inboundComments();
      await mention("One");
      await mention("Two", question.uuid);
      await drainRelays();
      await drainRelays();
      expect(sent()).toHaveLength(2);
      for (const [index, text] of ["One", "Two"].entries()) {
        expect(sent()[index]).toMatchObject({
          destination: { channel, thread: undefined },
          text: `<b>Bob</b> on task Item (${taskUrl()}):\n\n@Admin ${text}\n\n<i>Reply to this message to answer Bob.</i>`,
        });
      }
    });

    it("routes a quoted reply to the agent, also one missed while offline, and never approves a plain message", async () => {
      await mention("One");
      await mention("Two");
      await drainRelays();
      await drainRelays();
      const [first, second] = await db.externalPost.findMany({ where: { companyUuid }, orderBy: { ts: "asc" } });
      await receive("Live yes", second.ts);
      const missed = incoming("Missed yes", first.ts);
      const read = vi.fn(async (request: { channel: string; thread?: string }) =>
        ({ messages: request.channel === channel && request.thread === first.ts ? [missed] : [] }));
      const worker = new InboundWorker(
        queue, { user: plainUser, open: async () => ({ channel }) }, read, 14 * DAY_MS, router, () => true,
      );
      worker.setConnected(true);
      await worker.tick();
      await receive("Plain yes");
      const rows = await inboundComments();
      expect(rows.map(({ content }) => [/> (.*)/.exec(content)![1], eligible(content), content.includes(`(agent:${agentUuid})`)])).toEqual([
        ["Live yes", true, true], ["Missed yes", true, true], ["Plain yes", false, true],
      ]);
    });

    it("sends feedback without a thread", async () => {
      await raise();
      await drainNotices();
      const [{ ts }] = await notices();
      send.mockClear();
      await receive("Yes", ts!);
      await db.task.delete({ where: { uuid: taskUuid } });
      await receive("Yes", ts!);
      expect(sent()).toHaveLength(2);
      for (const { destination } of sent()) expect(destination).toEqual({ channel, thread: undefined });
      expect(texts()[1]).toMatch(new RegExp(`^\\(!\\) Couldn't send that to ${PRODUCT_NAME}\\.`));
    });
  });

  describe("without send receipts", () => {
    async function queueFeedback() {
      await db.task.delete({ where: { uuid: taskUuid } });
      await queue.persist(incoming("Hi"));
      await queue.drain(router(), [], () => true);
    }
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ["mention", () => mention("Hi"), drainRelays],
      ["approval request", () => raise(), drainNotices],
      ["feedback message", queueFeedback, flush],
    ];

    it.each(cases)("never repeats a %s that may have arrived", async (_case, enqueue, drain) => {
      await enqueue();
      send.mockRejectedValue(new Error("connection reset"));
      for (let attempt = 0; attempt < 3; attempt++) {
        await drain();
        await makeDue();
      }
      expect(send).toHaveBeenCalledTimes(1);
      expect([...await relays(), ...await notices()].every(job => job.nextAttemptAt === null)).toBe(true);
    });

    it.each(cases)("repeats a first %s that was rate-limited", async (_case, enqueue, drain) => {
      await enqueue();
      send.mockRejectedValueOnce(new ReplayRateLimited(Date.now() + 60_000));
      await drain();
      await drain();
      expect(send).toHaveBeenCalledTimes(1);
      for (let attempt = 0; attempt < 2; attempt++) {
        await makeDue();
        await drain();
      }
      expect(send).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["mention", () => mention("Hi"), drainAdminRelays], ["approval request", () => raise(), drainUserNotices],
    ] as const)("sends a %s later when this worker lost its connection just before the send", async (_case, enqueue, drain) => {
      await enqueue();
      const attempted = async () => [...await relays(), ...await notices()].some(job => job.attemptedAt);
      let lost = false;
      const open = vi.spyOn(provider, "openDirectMessage").mockImplementationOnce(async () => { lost = true; return channel; });
      // The connection is still there before the attempt is stored, and gone after it.
      let checksAfterOpen = 0;
      await drain(provider, () => !lost || ++checksAfterOpen === 1);
      open.mockRestore();
      expect(send).not.toHaveBeenCalled();
      expect(await attempted()).toBe(false);
      await makeDue();
      await drain(provider, () => true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("picks the thread again when the connection was lost before a mention was sent", async () => {
      capabilities.directMessageThreads = true;
      await mention("One");
      await mention("Two");
      await drainRelays();
      const [{ thread: old }] = await db.externalAdminThread.findMany({ where: { companyUuid } });
      let checksAfterOpen: number | undefined;
      vi.spyOn(provider, "openDirectMessage").mockImplementationOnce(async () => { checksAfterOpen = 0; return channel; });
      await drainAdminRelays(provider, () => checksAfterOpen === undefined || ++checksAfterOpen === 1);
      expect((await relays())[1]).toMatchObject({ channel: null, thread: null, questionTs: null, attemptedAt: null });
      await db.externalAdminThread.updateMany({ where: { companyUuid, thread: old }, data: { thread: "m-newer" } });
      await makeDue();
      await drainRelays();
      expect(sent().map(({ destination }) => destination)).toEqual([{ channel, thread: undefined }, { channel, thread: "m-newer" }]);
    });

    it("keeps looking for an earlier unclear send in its own channel when the connection is lost before the next one", async () => {
      capabilities.sendReceipts = true;
      const find = vi.fn(async () => undefined);
      provider.findRelayedMessage = find;
      await raise();
      send.mockRejectedValueOnce(new Error("connection reset"));
      await drainNotices();
      const [{ attemptedAt }] = await notices();
      expect(attemptedAt).not.toBeNull();
      await makeDue();
      let checksAfterOpen: number | undefined;
      vi.spyOn(provider, "openDirectMessage").mockImplementationOnce(async () => { checksAfterOpen = 0; return "another-room"; });
      await drainUserNotices(provider, () => checksAfterOpen === undefined || ++checksAfterOpen === 1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await notices()).toMatchObject([{ channel, attemptedAt }]);
      await makeDue();
      await drainNotices();
      expect(find).toHaveBeenLastCalledWith(expect.objectContaining({ channel }));
      expect(send).toHaveBeenCalledTimes(2);
    });

    it("takes a feedback message off the queue before it is sent, so a crash cannot repeat it", async () => {
      await queueFeedback();
      send.mockImplementationOnce(async () => {
        expect(await db.externalInboundEvent.count({ where: { channel, feedbackRetryAt: { not: null } } })).toBe(0);
        return { channel, ts: messageId() };
      });
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it("sends the agent's name in the text when messages cannot carry it", async () => {
    capabilities.directMessageThreads = true;
    await mention("One");
    await mention("Two");
    await drainRelays();
    await drainRelays();
    expect(texts()[0]).toMatch(/^<b>Bob<\/b> on task /);
    expect(texts()[1]).toBe("<b>Bob</b>\n@Admin Two");
  });

  it.each([
    ["the platform has no receipts", async () => {}],
    ["its comment is deleted", async () => {
      capabilities.sendReceipts = true;
      await db.comment.deleteMany({ where: { companyUuid, authorUuid: agentUuid, content: { contains: "First" } } });
    }],
  ])("repeats the deploy reminder when the first comment may not have arrived and %s", async (_case, change) => {
    capabilities.directMessageThreads = true;
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    await receive("Ready?");
    await mention("First");
    send.mockRejectedValueOnce(new Error("connection reset"));
    await drainRelays();
    await change();
    await makeDue();
    await drainRelays();
    await mention("Second");
    await drainRelays();
    expect(texts().map(text => [text.includes("First"), text.includes("to approve a deploy")])).toEqual([[true, true], [false, true]]);
  });

  describe("text over the platform's limit", () => {
    const auth = (): AgentAuthContext => ({
      type: "agent", companyUuid, actorUuid: agentUuid, agentName: "Bob", ownerUuid: adminUuid, roles: [], permissions: [],
    });
    const audit = () => ({ provider: null, entity: null, channel: null, ts: null, permalink: null });

    it("shortens a mention, with a link, the deploy reminder and a closed code block", async () => {
      await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true, title: "T".repeat(3_000) } });
      await mention("```\n" + "x".repeat(5_000) + "\n```");
      await drainRelays();
      const [text] = texts();
      expect(text.length).toBeLessThanOrEqual(2_000);
      expect(text.length).toBeGreaterThan(1_950);
      expect(text).toContain("x…\n```\n\nRead the full comment in " + PRODUCT_NAME + " (" + taskUrl() + ")\n\nNote: to approve a deploy, answer in " + PRODUCT_NAME + ". A Plain Chat reply doesn't count.");
      expect(text).toContain("T… (" + taskUrl() + ")");
      expect(text).toMatch(/<i>Reply to this message to answer Bob\.<\/i>$/);
    });

    it("shortens a request and a summary, and keeps their link", async () => {
      capabilities.maxTextLength = 350;
      await raise("Q".repeat(300));
      await drainNotices();
      for (let index = 0; index < 3; index++) await raiseEarlier(index + "Q".repeat(299));
      await db.approvalRequest.updateMany({ where: { companyUuid }, data: { createdAt: new Date(Date.now() - 2 * DAY_MS) } });
      await enqueuePendingSummaries(new Date());
      await drainNotices();
      expect(texts()).toHaveLength(2);
      for (const text of texts()) {
        expect(text.length).toBeLessThanOrEqual(350);
        expect(text).toContain("Q…");
        expect(text).toMatch(/\(https:\/\/chorus\.example\.test\/pending\)$/);
      }
    });

    it("still sends a mention, a request and feedback when not even their links fit", async () => {
      const pointer = `Open ${PRODUCT_NAME} to read a message that is too long to show here`;
      capabilities.maxTextLength = pointer.length + 1;
      await mention("Hi");
      await raise();
      await drainRelays();
      await drainNotices();
      await receive("Yes", (await notices())[0].ts!);
      expect(texts()).toEqual(Array(3).fill(pointer));
      expect([...await relays(), ...await notices()].every(job => job.nextAttemptAt === null)).toBe(true);
    });

    it("refuses an agent's own message before sending, and states the limit", async () => {
      await expect(postExternal(provider, auth(), { channel }, "x".repeat(1_990), audit()))
        .rejects.toThrow("The text is too long. Plain Chat accepts at most 1989 characters here, and this text has 1990 in its markup.");
      expect(send).not.toHaveBeenCalled();
      await postExternal(provider, auth(), { channel, thread: "m1" }, "x".repeat(1_989), audit());
      expect(sent()).toMatchObject([{ destination: { channel }, text: "<b>Bob</b>\n" + "x".repeat(1_989) }]);
      expect(await db.externalPost.findFirst({ where: { companyUuid } })).toMatchObject({ thread: null });
    });
  });

  describe("a message that the platform splits into parts that can each start a thread", () => {
    let otherAgentUuid: string;
    let otherTaskUuid: string;
    let nextParts: string[];

    beforeEach(async () => {
      capabilities.directMessageThreads = true;
      capabilities.sendReceipts = true;
      nextParts = [messageId(), messageId(), messageId()];
      send.mockImplementation(async ({ destination }) => {
        if ("thread" in destination && destination.thread) return { channel, ts: messageId() };
        return { channel, ts: nextParts[0], laterParts: nextParts.slice(1) };
      });
      otherAgentUuid = (await db.agent.create({ data: { companyUuid, name: "Other", ownerUuid: adminUuid } })).uuid;
      otherTaskUuid = (await db.task.create({ data: {
        companyUuid, projectUuid, title: "Other item", assigneeType: "agent", assigneeUuid: otherAgentUuid, createdByUuid: otherAgentUuid,
      } })).uuid;
    });

    it("reminds of the deploy process once, also when the talk goes on under a later part", async () => {
      await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
      await mention("Long");
      await drainRelays();
      await receive("Yes", nextParts[1]);
      await mention("Again");
      await drainRelays();
      expect(sent().map(({ destination }) => destination)).toEqual([{ channel }, { channel, thread: nextParts[1] }]);
      expect(texts().map(text => text.includes("to approve a deploy"))).toEqual([true, false]);
    });

    it("reminds of the deploy process once under all parts of an agent's own post", async () => {
      await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
      await postExternal(provider, {
        type: "agent", companyUuid, actorUuid: agentUuid, agentName: "Bob", ownerUuid: adminUuid, roles: [], permissions: ["task:read"],
      }, { channel }, "Long", { provider: PLAIN, entity: { type: "task", uuid: taskUuid }, channel, ts: null, permalink: null });
      for (const part of [nextParts[1], nextParts[2]]) {
        await receive("Yes", part);
        await mention("Fine");
        await drainRelays();
      }
      expect(sent().map(({ destination }) => destination))
        .toEqual([{ channel }, { channel, thread: nextParts[1] }, { channel, thread: nextParts[2] }]);
      expect(texts().map(text => text.includes("to approve a deploy"))).toEqual([false, true, false]);
    });

    async function mentionOther(text: string) {
      await createComment({
        companyUuid, targetType: "task", targetUuid: otherTaskUuid, authorType: "agent", authorUuid: otherAgentUuid,
        content: `@[Admin](user:${adminUuid}) ${text}`,
      });
      await drainRelays();
    }
    async function sendSummary() {
      await raiseEarlier();
      await enqueuePendingSummaries(new Date());
      await drainNotices();
    }
    /** Moves everything that was sent or said so far this many days into the past. */
    async function daysLater(days: number) {
      const age = days + " days";
      await db.$executeRaw`UPDATE "ExternalPost" SET "createdAt" = "createdAt" - ${age}::interval WHERE "channel" = ${channel}`;
      await db.$executeRaw`UPDATE "ExternalThreadSubscription" SET "subscribedAt" = "subscribedAt" - ${age}::interval WHERE "channel" = ${channel}`;
      await db.$executeRaw`
        UPDATE "ExternalConversation" SET "subscribedAt" = "subscribedAt" - ${age}::interval, "lastActivityAt" = "lastActivityAt" - ${age}::interval
        WHERE "channel" = ${channel}`;
    }
    const lastDelivery = async () => {
      const { content, targetUuid } = (await inboundComments()).at(-1)!;
      return { item: targetUuid, agents: [...content.matchAll(/\(agent:([^)]*)\)/g)].map(([, uuid]) => uuid), eligible: eligible(content) };
    };
    const sender = (uuid: string): AgentAuthContext => ({
      type: "agent", companyUuid, actorUuid: uuid, ownerUuid: undefined, roles: [], permissions: ["task:read", "task:write"], agentName: "Other",
    });
    const audit = (entity: ExternalAudit["entity"]) => ({ provider: PLAIN, channel: null, ts: null, permalink: null, entity });
    const toOther = () => ({ item: otherTaskUuid, agents: [otherAgentUuid], eligible: true });
    const replayed = async (since: Date) => (await queue.subscriptions(since)).filter(request => request.channel === channel).map(({ thread }) => thread).sort();

    it("keeps its item under every part, for as long as any part is in use", async () => {
      await mentionOther("Long");
      expect(await db.externalPost.findMany({ where: { channel }, select: { ts: true } })).toEqual([{ ts: nextParts[0] }]);
      const [first, second, third] = nextParts;
      for (const used of [second, third, first, third, second]) {
        await daysLater(10);
        expect(await replayed(new Date(Date.now() - 14 * DAY_MS))).toEqual(nextParts);
        await receive("Still here", used);
        expect(await lastDelivery()).toEqual(toOther());
      }
      await daysLater(20);
      expect(await replayed(new Date(Date.now() - 14 * DAY_MS))).toEqual([]);
      await receive("Too late", third);
      expect(await lastDelivery()).toMatchObject({ item: taskUuid, agents: [agentUuid] });
    });

    it("reaches an agent that joined under another part", async () => {
      await mentionOther("Long");
      await provider.subscribe({ channel, thread: nextParts[1], route: { companyUuid, agentUuid, entityType: "task", entityUuid: otherTaskUuid } });
      for (const thread of nextParts) {
        await receive("Both of you", thread);
        expect((await lastDelivery()).agents.sort()).toEqual([agentUuid, otherAgentUuid].sort());
      }
    });

    it("is read whole after a reconnect when it was linked to an item only after it was sent", async () => {
      await postExternal(provider, sender(otherAgentUuid), { user: "someone" }, "Long", audit(null));
      expect(await replayed(new Date(0))).toEqual([]);
      await provider.subscribe({
        channel, thread: nextParts[0], route: { companyUuid, agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid },
      });
      expect(await replayed(new Date(0))).toEqual(nextParts);
    });

    it("never takes a reply for an approval under any part of a notice, however old it is", async () => {
      await sendSummary();
      expect(await notices()).toMatchObject([{ ts: nextParts[0] }]);
      await daysLater(20);
      for (const thread of nextParts) {
        await provider.subscribe({ channel, thread, route: { companyUuid, agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid } });
        await receive("Yes", thread);
        expect(await lastDelivery()).toMatchObject({ item: otherTaskUuid, eligible: false });
      }
    });

    it("sends a reply under any part of a request to the agent that asked", async () => {
      await db.approvalRequest.deleteMany({ where: { companyUuid } });
      await createRequest({
        companyUuid, actor: { type: "agent", uuid: otherAgentUuid }, targetType: "task", targetUuid: otherTaskUuid, question: "Go?",
        options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], addressees: [{ type: "user", uuid: adminUuid }],
      });
      await drainNotices();
      for (const thread of nextParts) {
        await receive("Why?", thread);
        expect(await lastDelivery()).toEqual({ ...toOther(), eligible: false });
      }
    });

    it("never continues with an agent's answer under a part of a notice", async () => {
      await sendSummary();
      for (const thread of nextParts) {
        await receive("What is this about?", thread);
        const question = (await inboundComments()).at(-1)!;
        expect(await mention("An answer", question.uuid)).toMatchObject({ replyToCommentUuidUsed: false });
        await drainRelays();
        expect(sent().at(-1)!.destination).toEqual({ channel, thread: undefined });
        await db.externalAdminThread.deleteMany({ where: { channel } });
      }
    });

    it.each([true, false])("lets only the agent that sent it use each of its threads (about an item: %s)", async withItem => {
      await postExternal(provider, sender(otherAgentUuid), { user: "someone" }, "Long", audit(withItem ? { type: "task", uuid: otherTaskUuid } : null));
      for (const thread of nextParts) {
        await expect(requireDirectMessageAccess(provider, sender(otherAgentUuid), channel, thread)).resolves.toBeUndefined();
        await expect(requireDirectMessageAccess(provider, sender(agentUuid), channel, thread)).rejects.toThrow("outside the calling agent's access");
      }
      expect(await replayed(new Date(0))).toEqual(withItem ? nextParts : []);
    });

    it.each(["mention", "notice"])("is recorded the same way when the send of a %s is confirmed only later", async kind => {
      const found = { channel, ts: nextParts[0], laterParts: nextParts.slice(1) };
      provider.findRelayedMessage = vi.fn(async () => found);
      send.mockRejectedValueOnce(new Error("no answer"));
      if (kind === "mention") await mentionOther("Long");
      else await sendSummary();
      expect(await db.externalConversation.count({ where: { channel } })).toBe(0);
      // This reply was handled before the send was confirmed.
      await receive("Quick", nextParts[2]);
      await makeDue();
      await (kind === "mention" ? drainRelays() : drainNotices());
      expect(send).toHaveBeenCalledTimes(1);
      const parts = await db.externalConversation.findMany({ where: { channel, partOf: { not: null } }, orderBy: { thread: "asc" } });
      expect(parts.map(({ thread, partOf }) => ({ thread, partOf }))).toEqual(found.laterParts.map(thread => ({ thread, partOf: found.ts })));
      expect(await replayed(new Date(0))).toEqual(nextParts);
      await receive("Later", nextParts[1]);
      expect(await lastDelivery()).toMatchObject(kind === "mention" ? toOther() : { item: taskUuid, eligible: false });
    });

    it("moves an answer out of the notice when it was queued before the send of the notice was confirmed", async () => {
      send.mockRejectedValueOnce(new Error("no answer"));
      await sendSummary();
      await receive("Quick", nextParts[2]);
      await mention("An answer", (await inboundComments())[0].uuid);
      expect(await relays()).toMatchObject([{ thread: nextParts[2] }]);
      provider.findRelayedMessage = async () => ({ channel, ts: nextParts[0], laterParts: nextParts.slice(1) });
      await makeDue();
      await drainNotices();
      await drainRelays();
      expect(sent().at(-1)).toMatchObject({ destination: { channel, thread: undefined }, text: expect.stringContaining("An answer") });
    });

    it("keeps every part of a notice when the first reply knows fewer of them than the sender", async () => {
      send.mockImplementationOnce(async () => {
        const [{ uuid }] = await notices();
        provider.ownThreadRoute = async () => ({ sendId: uuid });
        provider.findRelayedMessage = async () => undefined;
        await receive("Quick", nextParts[2]);
        return { channel, ts: nextParts[0], laterParts: nextParts.slice(1) };
      });
      await sendSummary();
      delete provider.ownThreadRoute;
      await daysLater(20);
      for (const thread of nextParts) {
        await provider.subscribe({ channel, thread, route: { companyUuid, agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid } });
        await receive("Yes", thread);
        expect(await lastDelivery()).toMatchObject({ item: otherTaskUuid, eligible: false });
      }
    });

    it("asks the platform about a direct message without a record, however old it is", async () => {
      const root = "m" + (Date.now() - 20 * DAY_MS) + "-root";
      provider.ownThreadRoute = vi.fn(async () => ({ sendId: "unknown" }));
      await provider.subscribe({ channel, thread: root, route: { companyUuid, agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid } });
      await receive("Yes", root);
      expect(await lastDelivery()).toMatchObject({ item: otherTaskUuid, eligible: false });

      // The message was about another item than the one the agent joined it for.
      provider.ownThreadRoute = async () => ({ agentUuid, entityType: "task", entityUuid: taskUuid });
      await db.externalConversation.updateMany({ where: { channel }, data: { lastActivityAt: null } });
      await receive("Yes", root);
      expect(await lastDelivery()).toMatchObject({ item: otherTaskUuid, agents: [otherAgentUuid], eligible: false });
    });

    it("does not bring an old direct message without a record back to life", async () => {
      const root = "m" + (Date.now() - 20 * DAY_MS) + "-root";
      provider.ownThreadRoute = async () => ({ agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid });
      for (const text of ["First", "Yes"]) {
        await receive(text, root);
        expect(await lastDelivery()).toEqual({ item: taskUuid, agents: [agentUuid], eligible: false });
      }
      // The default item's agent answers there, which keeps the thread in use.
      await mention("An answer", (await inboundComments()).at(-1)!.uuid);
      await drainRelays();
      expect(sent().at(-1)).toMatchObject({ destination: { channel, thread: root } });
      for (const text of ["Yes", "Yes!"]) {
        await receive(text, root);
        expect(await lastDelivery()).toEqual({ item: taskUuid, agents: [agentUuid], eligible: false });
      }
    });

    it("does not let an old direct message without a record decide between two items", async () => {
      const root = "m" + (Date.now() - 20 * DAY_MS) + "-root";
      provider.ownThreadRoute = async () => ({ agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid });
      await provider.subscribe({ channel, thread: root, route: { companyUuid, agentUuid: otherAgentUuid, entityType: "task", entityUuid: otherTaskUuid } });
      await receive("Yes", root);
      expect(await lastDelivery()).toEqual(toOther());

      await daysLater(20);
      await provider.subscribe({ channel, thread: root, route: { companyUuid, agentUuid, entityType: "task", entityUuid: taskUuid } });
      for (const text of ["Yes", "Yes!"]) {
        const before = (await inboundComments()).length;
        await receive(text, root);
        const added = (await inboundComments()).slice(before);
        expect(added.length).toBeGreaterThan(0);
        expect(added.filter(({ content }) => eligible(content))).toEqual([]);
      }
    });

    it("continues its comment thread while a later part is in use", async () => {
      await mentionOther("Long");
      await db.externalAdminThread.updateMany({ where: { channel }, data: { lastSentAt: new Date(Date.now() - 2 * DAY_MS) } });
      await db.externalConversation.updateMany({ where: { channel, thread: nextParts[1] }, data: { lastActivityAt: new Date() } });
      const [first] = nextParts;
      await mentionOther("More");
      expect(sent().at(-1)).toMatchObject({ destination: { channel, thread: first } });
    });

    it("is recorded whole when the first reply comes before the send of a notice is confirmed", async () => {
      send.mockRejectedValueOnce(new Error("no answer"));
      await sendSummary();
      const [{ uuid }] = await notices();
      provider.ownThreadRoute = async () => ({ sendId: uuid });
      provider.findRelayedMessage = vi.fn(async () => { throw new Error("unavailable"); });
      await receive("Quick", nextParts[2]);
      expect(await inboundComments()).toEqual([]);
      expect(await notices()).toMatchObject([{ ts: null }]);

      provider.findRelayedMessage = async () => ({ channel, ts: nextParts[0], laterParts: nextParts.slice(1) });
      await db.externalInboundEvent.updateMany({ where: { channel }, data: { retryAt: new Date(0) } });
      await queue.drain(router(), [], () => true);
      expect(await lastDelivery()).toMatchObject({ item: taskUuid, eligible: false });
      expect(await notices()).toMatchObject([{ ts: nextParts[0] }]);
      expect(await replayed(new Date(0))).toEqual(nextParts);
    });
  });
});
