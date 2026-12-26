import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { createRequest } from "@/services/approval-request.service";
import { createComment } from "@/services/comment.service";
import { startPostgresDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext } from "@/types/auth";
import { drainAdminRelays } from "../admin-relay";
import { deliveryProvider, workspaceProviders } from "../delivery";
import { InboundQueue } from "../inbound";
import { chooseProvider, postExternal } from "../outbound";
import {
  ReplayRateLimited, wasRejected, type ExternalChannelProvider, type ExternalMessage, type ProviderCapabilities, type SendRequest,
} from "../provider";
import { slackModule } from "../providers/slack";
import { registerProviderModule } from "../registry";
import { createInboundRouter } from "../routing";
import type { CommonSettings } from "../settings";
import { drainUserNotices } from "../user-notices";
import { enqueuePendingSummaries } from "../user-notices-enqueue";
import { InboundWorker } from "../worker";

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
  let send: ReturnType<typeof vi.fn<(request: SendRequest) => Promise<{ channel: string; ts: string }>>>;
  let provider: ExternalChannelProvider;
  let capabilities: ProviderCapabilities;
  let nextId = 0;
  const queue = new InboundQueue(PLAIN);
  const plainUser = "plain-user";
  const slackUser = "UBOTH";

  const messageId = () => "m" + Date.now() + "-" + String(++nextId).padStart(6, "0");
  const taskUrl = () => `https://chorus.example.test/projects/${projectUuid}/tasks/${taskUuid}`;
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
      await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
      await receive("Deploy");
      await db.task.delete({ where: { uuid: taskUuid } });
      await receive("Yes", ts!);
      expect(sent()).toHaveLength(3);
      for (const { destination } of sent()) expect(destination).toEqual({ channel, thread: undefined });
      expect(texts()[2]).toMatch(/^\(!\) Couldn't send that to Chorus\./);
    });
  });

  describe("without send receipts", () => {
    async function queueFeedback() {
      await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
      await queue.persist(incoming("Deploy"));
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
      expect(text).toContain("x…\n```\n\nRead the full comment in Chorus (" + taskUrl() + ")\n\nNot a deploy approval.");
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
      capabilities.maxTextLength = 60;
      await mention("Hi");
      await raise();
      await drainRelays();
      await drainNotices();
      await receive("Yes", (await notices())[0].ts!);
      expect(texts()).toEqual(Array(3).fill("Open Chorus to read a message that is too long to show here"));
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
});
