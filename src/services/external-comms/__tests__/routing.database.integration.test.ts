import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { createComment, listComments } from "@/services/comment.service";
import { answerRequest, createRequest, withdrawRequest } from "@/services/approval-request.service";
import { runPendingDigest } from "@/services/pending-digest.service";
import { drainAdminRelays } from "../admin-relay";
import { InboundQueue } from "../inbound";
import { externalProviders } from "../index";
import { postExternal } from "../outbound";
import { ExternalThreadUnavailable, ReplayRateLimited, type ExternalChannelProvider, type ExternalMessage, type SendRequest } from "../provider";
import { createInboundRouter } from "../routing";
import { prisma } from "@/lib/prisma";
import { recordNotice } from "../notice-thread";
import { drainUserNotices } from "../user-notices";
import { enqueuePendingSummaries } from "../user-notices-enqueue";
import { InboundWorker } from "../worker";
import { slackPlatform } from "../providers/slack/platform";
import { PRODUCT_NAME } from "@/lib/brand";

const state = vi.hoisted(() => ({ db: null as unknown }));
const log = vi.hoisted(() => {
  const methods = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { ...methods, child: () => methods };
});
vi.mock("@/lib/logger", () => ({ default: log }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;

describe.skipIf(!databaseUrl)("Slack routing on PostgreSQL", () => {
  let db: PrismaClient;
  let companyUuid: string;
  let projectUuid: string;
  let bob: { uuid: string; name: string };
  let riker: { uuid: string; name: string };
  let adminUuid: string;
  let taskUuid: string;
  let channel: string;
  let groupChannel: string;
  let nextTs = 0;
  let send: ReturnType<typeof vi.fn<(request: SendRequest) => Promise<{ channel: string; ts: string }>>>;
  let provider: ExternalChannelProvider;
  let queue: InboundQueue;
  const companies: string[] = [];
  const channels: string[] = [];
  const slackUser = "UMAPPED";

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    state.db = db;
    const getProvider = externalProviders.get.bind(externalProviders);
    vi.spyOn(externalProviders, "get").mockImplementation(id => id === "slack" ? provider : getProvider(id));
  });

  beforeEach(async () => {
    const suffix = randomUUID().replace(/-/g, "");
    channel = "D" + suffix;
    groupChannel = "C" + suffix;
    channels.push(channel, groupChannel);
    companyUuid = (await db.company.create({ data: { name: "External routing " + suffix } })).uuid;
    companies.push(companyUuid);
    const admin = await db.user.create({ data: { companyUuid, oidcSub: "test", name: "Admin", workspaceAdmin: true } });
    adminUuid = admin.uuid;
    await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: adminUuid, externalUser: slackUser } });
    projectUuid = (await db.project.create({ data: { companyUuid, name: "Routing" } })).uuid;
    bob = await db.agent.create({ data: { companyUuid, name: "Bob", ownerUuid: adminUuid } });
    riker = await db.agent.create({ data: { companyUuid, name: "Riker", ownerUuid: adminUuid } });
    taskUuid = (await db.task.create({ data: {
      companyUuid, projectUuid, title: "External routing", assigneeType: "agent", assigneeUuid: bob.uuid,
      createdByUuid: bob.uuid,
    } })).uuid;
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + taskUuid);
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    queue = new InboundQueue("slack");
    send = vi.fn(async request => ({
      channel: "channel" in request.destination ? request.destination.channel : channel,
      ts: timestamp(),
    }));
    provider = {
      ...slackPlatform, id: "slack", send,
      read: async () => ({ messages: [] }),
      readInbound: async () => ({ messages: [] }),
      connect: async () => {}, disconnect: async () => {}, configure: () => {},
      openDirectMessage: async () => channel,
      permalink: async (destination, ts) => "https://work.slack.com/archives/" + destination + "/p" + ts.replace(".", ""),
      userDisplayName: async () => "Slack sender",
      subscribe: request => queue.subscribe(request),
      onInbound: () => () => {},
      health: () => ({ connected: true }),
    };
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    const where = { companyUuid: { in: companies } };
    await db.externalInboundEvent.deleteMany({ where: { provider: "slack", channel: { in: channels } } });
    await db.externalConversation.deleteMany({ where: { provider: "slack", channel: { in: channels } } });
    await db.externalThreadSubscription.deleteMany({ where });
    await db.externalAdminRelay.deleteMany({ where });
    await db.externalAdminThread.deleteMany({ where });
    await db.externalPost.deleteMany({ where });
    await db.externalUserNotice.deleteMany({ where });
    await db.approvalRequest.deleteMany({ where });
    await db.proposal.deleteMany({ where });
    await db.idea.deleteMany({ where });
    await db.externalUserIdentity.deleteMany({ where });
    await db.mention.deleteMany({ where });
    await db.activity.deleteMany({ where });
    await db.daemonSession.deleteMany({ where });
    await db.notification.deleteMany({ where });
    await db.notificationPreference.deleteMany({ where });
    await db.comment.deleteMany({ where });
    await db.daemonConnection.deleteMany({ where });
    await db.task.deleteMany({ where });
    await db.projectMember.deleteMany({ where });
    await db.project.deleteMany({ where });
    await db.agent.deleteMany({ where });
    await db.user.deleteMany({ where });
    await db.company.deleteMany({ where: { uuid: { in: companies } } });
    await db.$disconnect();
    vi.restoreAllMocks();
  });

  function timestamp() {
    return String(Math.floor(Date.now() / 1000)) + "." + String(++nextTs).padStart(6, "0");
  }

  async function postRoot() {
    const { messageId } = await postExternal(provider, {
      type: "agent", companyUuid, actorUuid: bob.uuid, agentName: bob.name, ownerUuid: adminUuid,
      roles: [], permissions: ["task:read"],
    }, { channel: groupChannel }, "Root message", {
      provider: "slack", entity: { type: "task", uuid: taskUuid }, channel: groupChannel, ts: null, permalink: null,
    });
    return { ts: messageId };
  }

  async function receive(text: string, patch: Partial<ExternalMessage> = {}, late = false) {
    const message = {
      channel, ts: timestamp(), originalAt: new Date(), user: slackUser,
      text, raw: {}, directMessage: (patch.channel ?? channel) === channel, ...patch,
    };
    // Slack retries the same channel + ts before and after delivery.
    await queue.persist(message, late);
    await queue.persist(message, late);
    const handle = createInboundRouter(provider, 14 * 86_400_000);
    await queue.drain(handle, [], () => true);
    await queue.flushFeedback(send, () => true);
    await queue.persist(message, late);
    await queue.drain(handle, [], () => true);
    await queue.flushFeedback(send, () => true);
  }

  async function comments() {
    return (await listComments({ companyUuid, targetType: "task", targetUuid: taskUuid })).comments;
  }

  function marker(content: string) {
    const block = /~~~external-comms\n(.+)\n~~~$/.exec(content);
    expect(block).not.toBeNull();
    return JSON.parse(block![1]);
  }

  it("deduplicates a posted thread reply and queues the agent's daemon turn", async () => {
    const { ts } = await postRoot();
    await db.daemonConnection.create({ data: {
      companyUuid, agentUuid: bob.uuid, clientType: "codex", status: "online",
      host: "test", cwd: "/test",
    } });
    send.mockClear();
    const originalAt = new Date(Date.now() - 2 * 86_400_000);
    await receive("Yes\nhttps://work.slack.com/files/attach", { channel: groupChannel, thread: ts, originalAt }, true);
    const rows = await comments();
    expect(rows).toHaveLength(1);
    expect(rows[0].author).toMatchObject({ name: "External comms", builtInKind: "external_comms" });
    expect(rows[0].content).toContain("@[Bob](agent:" + bob.uuid + ")");
    expect(rows[0].content).toContain("Late external message, sent 2 days ago");
    expect(rows[0].content).toContain("https://work.slack.com/files/attach");
    expect(marker(rows[0].content)).toMatchObject({
      externalUserName: "Slack sender",
      adminMapped: true, late: true, originalAt: originalAt.toISOString(),
      permalink: expect.stringContaining(groupChannel), approvalEligible: true,
    });
    const notification = await db.notification.findFirstOrThrow({
      where: { recipientUuid: bob.uuid, companyUuid, entityUuid: taskUuid, action: "mentioned" },
    });
    expect(await db.daemonSessionTurn.count({ where: { wakeNotificationUuid: notification.uuid } })).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("ignores stored channel thread routes while Slack is unbound", async () => {
    const { ts } = await postRoot();
    await db.externalThreadSubscription.create({ data: {
      provider: "slack", channel: groupChannel, thread: ts, companyUuid, agentUuid: riker.uuid,
      entityType: "task", entityUuid: taskUuid,
    } });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", undefined);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", undefined);
    provider.ownThreadRoute = vi.fn();
    send.mockClear();

    await receive("Reply to an old workspace", { channel: groupChannel, thread: ts });

    expect(await comments()).toHaveLength(0);
    expect(provider.ownThreadRoute).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("persists the wake even when the post-commit broadcaster never runs", async () => {
    const { ts } = await postRoot();
    await db.daemonConnection.create({ data: {
      companyUuid, agentUuid: bob.uuid, clientType: "codex", status: "online",
      host: "test", cwd: "/test",
    } });
    await queue.persist({ channel: groupChannel, thread: ts, ts: timestamp(),
      originalAt: new Date(), user: slackUser, text: "A reply", directMessage: false, raw: {} });
    const route = createInboundRouter(provider, 14 * 86_400_000);
    await queue.drain(async (event, tx) => {
      const result = await route(event, tx);
      return result ? { ...result, publish: undefined } : undefined;
    }, [], () => true);
    const notification = await db.notification.findFirstOrThrow({
      where: { recipientUuid: bob.uuid, companyUuid, entityUuid: taskUuid, action: "mentioned" },
    });
    expect(await db.daemonSessionTurn.count({ where: { wakeNotificationUuid: notification.uuid } })).toBe(1);
    expect(await comments()).toHaveLength(1);
  });

  it("keeps cross-entity subscriptions informational and falls back to trusted root metadata", async () => {
    const thread = timestamp();
    const other = await db.task.create({ data: {
      companyUuid, projectUuid, title: "Another workflow", createdByUuid: bob.uuid,
    } });
    provider.ownThreadRoute = vi.fn(async () => ({ agentUuid: bob.uuid, entityType: "task", entityUuid: taskUuid }));
    await receive("First reply", { channel: groupChannel, thread });
    expect(marker((await comments())[0].content).approvalEligible).toBe(true);
    await db.externalPost.create({ data: {
      provider: "slack", channel: groupChannel, ts: thread, companyUuid, agentUuid: bob.uuid,
      entityType: "task", entityUuid: taskUuid,
    } });
    await provider.subscribe({ channel: groupChannel, thread,
      route: { companyUuid, agentUuid: riker.uuid, entityType: "task", entityUuid: other.uuid } });
    await receive("Second reply", { channel: groupChannel, thread });
    const { comments: subscribed } = await listComments({ companyUuid, targetType: "task", targetUuid: other.uuid });
    expect(marker(subscribed[0].content)).toMatchObject({ adminMapped: true, approvalEligible: false });
  });

  it("keeps a DM thread reply pending when its unresolved root lookup fails transiently", async () => {
    const thread = timestamp();
    const reply = timestamp();
    provider.ownThreadRoute = vi.fn()
      .mockRejectedValueOnce(new Error("Slack unavailable"))
      .mockResolvedValue({ agentUuid: riker.uuid, entityType: "task", entityUuid: taskUuid });
    await queue.persist({ channel, thread, ts: reply, originalAt: new Date(), user: slackUser, text: "Reply", directMessage: true, raw: {} });
    const route = createInboundRouter(provider, 14 * 86_400_000);

    await queue.drain(route, [], () => true);
    expect(await comments()).toHaveLength(0);
    const event = await db.externalInboundEvent.findUniqueOrThrow({
      where: { provider_channel_ts: { provider: "slack", channel, ts: reply } },
    });
    expect(event.status).toBe("failed");

    const realNow = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(realNow + 16_000);
    try {
      await queue.drain(route, [], () => true);
    } finally {
      now.mockRestore();
    }
    const rows = await comments();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("@[Riker](agent:" + riker.uuid + ")");
  });

  it("delivers a known subscription informationally if its root lookup is rate-limited", async () => {
    const thread = timestamp();
    await provider.subscribe({ channel: groupChannel, thread,
      route: { companyUuid, agentUuid: riker.uuid, entityType: "task", entityUuid: taskUuid } });
    provider.ownThreadRoute = vi.fn().mockRejectedValue(new ReplayRateLimited(Date.now() + 120_000));

    await receive("Yes", { channel: groupChannel, thread });
    const rows = await comments();
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain("@[Riker](agent:" + riker.uuid + ")");
    expect(marker(rows[0].content)).toMatchObject({ adminMapped: true, approvalEligible: false });
  });

  it("retries Slack feedback after a restart without recreating the comment", async () => {
    const { ts: thread } = await postRoot();
    await db.externalUserNotice.create({ data: {
      provider: "slack", companyUuid, userUuid: adminUuid, kind: "pending_summary", refKey: "test",
      channel: groupChannel, ts: thread, nextAttemptAt: null,
    } });
    send.mockClear();
    send.mockRejectedValueOnce(new Error("temporary Slack error"));
    await receive("Confirm", { channel: groupChannel, thread });
    expect(send).toHaveBeenCalledTimes(1);
    await db.externalInboundEvent.updateMany({
      where: { provider: "slack", channel: groupChannel, feedbackText: { not: null } },
      data: { feedbackRetryAt: new Date() },
    });
    const restarted = new InboundQueue("slack");
    await restarted.flushFeedback(send, () => true);
    await restarted.flushFeedback(send, () => true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await comments()).toHaveLength(1);
  });

  async function answer(authorUuid = bob.uuid, replyToCommentUuid?: string) {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    return createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid,
      content: "@[Admin](user:" + adminUuid + ") Answer", replyToCommentUuid,
    });
  }

  function destinations() {
    return send.mock.calls.map(([request]) => request.destination);
  }

  it("answers each new DM under its own root and follows a reply back to an older thread", async () => {
    const first = timestamp();
    await receive("First?", { ts: first });
    await answer();
    await drainAdminRelays(provider, () => true);
    const second = timestamp();
    await receive("Second?", { ts: second });
    await answer();
    await drainAdminRelays(provider, () => true);
    await receive("More on the first", { thread: first });
    await answer();
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([first, second, first].map(thread => ({ channel, thread })));
    const followUp = (await comments()).find(row => row.content.includes("> More on the first"))!;
    expect(followUp.content).toContain("@[Bob]");
    expect(marker(followUp.content).approvalEligible).toBe(true);
  });

  it("pins explicit and implicit answers at enqueue, including a retry after another DM", async () => {
    const first = timestamp();
    const second = timestamp();
    const third = timestamp();
    await receive("First?", { ts: first });
    const [question] = await comments();
    await receive("Second?", { ts: second });
    const explicit = await answer(bob.uuid, question.uuid);
    expect(explicit.replyToCommentUuidUsed).toBe(true);
    expect(await answer()).not.toHaveProperty("replyToCommentUuidUsed");
    await receive("Third?", { ts: third });
    send.mockRejectedValueOnce(new Error("Lost receipt"));
    await drainAdminRelays(provider, () => true);
    await db.externalAdminRelay.updateMany({ where: { commentUuid: explicit.uuid }, data: { nextAttemptAt: new Date(0) } });
    provider.findRelayedMessage = vi.fn(async () => ({ channel, ts: timestamp() }));
    await drainAdminRelays(provider, () => true);
    expect(provider.findRelayedMessage).toHaveBeenCalledWith(expect.objectContaining({ channel, thread: first }));
    await drainAdminRelays(provider, () => true);
    await answer(bob.uuid, explicit.uuid); // Ordinary comments cannot redirect the relay.
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([first, second, third].map(thread => ({ channel, thread })));
  });

  it("ignores hints from another item, another sender, or a public channel", async () => {
    const other = await db.task.create({ data: {
      companyUuid, projectUuid, title: "Separate item", createdByUuid: bob.uuid,
      assigneeType: "agent", assigneeUuid: bob.uuid,
    } });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + other.uuid);
    await receive("Other item?");
    const differentItem = await db.comment.findFirstOrThrow({ where: { companyUuid, targetUuid: other.uuid } });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + taskUuid);
    const { ts } = await postRoot();
    await receive("In public", { channel: groupChannel, thread: ts });
    await receive("Different sender", { user: "UOTHER" });
    expect(await db.externalAdminThread.count({ where: { companyUuid, entityUuid: taskUuid } })).toBe(0);
    const invalid = [differentItem, ...await comments()];
    const current = timestamp();
    await receive("Here", { ts: current });
    send.mockClear();
    for (const hint of invalid) {
      expect((await answer(bob.uuid, hint.uuid)).replyToCommentUuidUsed).toBe(false);
      await drainAdminRelays(provider, () => true);
    }
    expect(destinations()).toEqual(Array(3).fill({ channel, thread: current }));
  });

  it.each([-60, 60])("keeps a question arriving during a new send with Slack clock skew of %i seconds", async skew => {
    await answer();
    const ts = (Math.floor(Date.now() / 1000) + skew) + ".123457";
    send.mockImplementationOnce(async () => {
      await receive("During send", { ts });
      return { channel, ts: timestamp() };
    });
    await drainAdminRelays(provider, () => true);
    await receive("Older replay", { ts: ts.replace("123457", "123456") }, true);
    expect(await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } }))
      .toMatchObject({ thread: ts, questionTs: ts, externalUser: slackUser });
    await answer();
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([{ channel }, { channel, thread: ts }]);
  });

  it("preserves a new question while an answer to the previous thread is in flight", async () => {
    const first = timestamp();
    const second = timestamp();
    await receive("First", { ts: first });
    await answer();
    send.mockImplementationOnce(async () => {
      await receive("Second", { ts: second });
      return { channel, ts: timestamp() };
    });
    await drainAdminRelays(provider, () => true);
    await answer();
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([{ channel, thread: first }, { channel, thread: second }]);
  });

  it("routes both named questions before and after answers even when the default item changes", async () => {
    const roots = [timestamp(), timestamp()];
    for (const ts of roots) await receive("Riker: check", { ts });
    const other = await db.task.create({ data: {
      companyUuid, projectUuid, title: "New default", createdByUuid: bob.uuid,
      assigneeType: "agent", assigneeUuid: bob.uuid,
    } });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + other.uuid);
    for (const thread of roots) {
      await receive("Before " + thread, { thread });
      await answer(riker.uuid);
      await drainAdminRelays(provider, () => true);
      await receive("After " + thread, { thread });
    }
    expect(destinations()).toEqual(roots.map(thread => ({ channel, thread })));
    const replies = (await comments()).filter(row => row.content.includes("> Before") || row.content.includes("> After"));
    expect(replies).toHaveLength(4);
    for (const row of replies) {
      expect(row.content).toContain("@[Riker]");
      expect(marker(row.content).approvalEligible).toBe(row.content.includes("> After"));
    }
    expect(await db.comment.count({ where: { companyUuid, targetUuid: other.uuid } })).toBe(0);
  });

  it("routes follow-ups during backoff after a definitive rejection and retries the original thread", async () => {
    const thread = timestamp();
    await receive("Riker: question", { ts: thread });
    const [question] = await comments();
    const reply = await answer(bob.uuid, question.uuid);
    const rejected = new Error("missing_scope");
    provider.isDefinitiveSendRejection = error => error === rejected;
    send.mockRejectedValueOnce(rejected);
    await drainAdminRelays(provider, () => true);
    await receive("Follow-up during backoff", { thread });
    const followUp = (await comments()).find(row => row.content.includes("> Follow-up during backoff"));
    expect(followUp?.content).toContain("@[Riker]");
    expect(marker(followUp!.content).approvalEligible).toBe(false);

    const job = await db.externalAdminRelay.findFirstOrThrow({ where: { commentUuid: reply.uuid } });
    expect(job).toMatchObject({ channel, thread, attemptedAt: null });
    expect(job.nextAttemptAt).toBeInstanceOf(Date);
    await receive("Newer question");
    await db.externalAdminRelay.update({ where: { uuid: job.uuid }, data: { nextAttemptAt: new Date(0) } });
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([{ channel, thread }, { channel, thread }]);
  });

  it("holds only the affected thread until a lost relay receipt restores the answering agent", async () => {
    const thread = timestamp();
    await receive("Riker: question", { ts: thread });
    const [question] = await comments();
    const other = timestamp();
    await receive("Riker: another question", { ts: other });
    const reply = await answer(bob.uuid, question.uuid);
    const before = timestamp();
    const sent = { channel, ts: timestamp() };
    send.mockRejectedValueOnce(new Error("Lost receipt"));
    await drainAdminRelays(provider, () => true);
    await receive("Before receipt", { ts: before, thread });
    await receive("After receipt", { thread });
    await receive("Separate follow-up", { thread: other });
    const pending = await comments();
    expect(pending.some(row => row.content.includes("> Separate follow-up"))).toBe(true);
    expect(pending.some(row => row.content.includes("receipt"))).toBe(false);

    // A rejection from the lookup says nothing about the earlier send.
    const lookupError = new Error("missing_scope");
    provider.isDefinitiveSendRejection = error => error === lookupError;
    provider.findRelayedMessage = vi.fn(async () => { throw lookupError; });
    await db.externalAdminRelay.updateMany({
      where: { commentUuid: reply.uuid }, data: { nextAttemptAt: new Date(0) },
    });
    await drainAdminRelays(provider, () => true);
    await queue.drain(createInboundRouter(provider, 14 * 86_400_000), [], () => true);
    expect((await comments()).some(row => row.content.includes("receipt"))).toBe(false);

    provider.findRelayedMessage = vi.fn(async () => sent);
    await db.externalAdminRelay.updateMany({
      where: { commentUuid: reply.uuid }, data: { nextAttemptAt: new Date(0) },
    });
    await drainAdminRelays(provider, () => true);
    await queue.drain(createInboundRouter(provider, 14 * 86_400_000), [], () => true);
    const delivered = (await comments()).filter(row => row.content.includes("receipt"));
    expect(delivered).toHaveLength(2);
    for (const row of delivered) {
      expect(row.content).toContain("@[Riker]");
      expect(marker(row.content).approvalEligible).toBe(row.content.includes("> After receipt"));
    }
    expect(delivered.find(row => row.content.includes("> After receipt"))!.content).toContain("@[Bob]");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps a follow-up sent before the first answer informational even when drained later", async () => {
    const thread = timestamp();
    await receive("Riker: question", { ts: thread });
    await queue.persist({ channel, ts: timestamp(), thread, originalAt: new Date(), user: slackUser,
      text: "Before the answer", directMessage: true, raw: {} });
    await answer(riker.uuid);
    await drainAdminRelays(provider, () => true);
    await queue.drain(createInboundRouter(provider, 14 * 86_400_000), [], () => true);
    const followUp = (await comments()).find(row => row.content.includes("> Before the answer"))!;
    expect(followUp.content).toContain("@[Riker]");
    expect(marker(followUp.content).approvalEligible).toBe(false);
  });

  it("never transfers approval from a deleted subscriber to an unanswered question", async () => {
    const thread = timestamp();
    await receive("Riker: question", { ts: thread });
    const other = await db.task.create({ data: {
      companyUuid, projectUuid, title: "Deleted subscriber", createdByUuid: bob.uuid,
    } });
    const route = { companyUuid, agentUuid: bob.uuid, entityType: "task", entityUuid: other.uuid };
    await queue.subscribe({ channel, thread, route });
    await db.externalPost.create({ data: { provider: "slack", channel, thread, ts: timestamp(), ...route } });
    await db.task.delete({ where: { uuid: other.uuid } });
    await receive("Follow-up", { thread });
    const reply = (await comments()).find(row => row.content.includes("> Follow-up"))!;
    expect(reply.content).toContain("@[Riker]");
    expect(marker(reply.content).approvalEligible).toBe(false);
  });

  it("holds a live reply during DM history backoff and until older replies have been replayed", async () => {
    const thread = timestamp();
    const offline = timestamp();
    const common = { channel, originalAt: new Date(), user: slackUser, directMessage: true, raw: {} };
    await queue.persist({ ...common, ts: timestamp(), thread, text: "Live" });
    let failed = false;
    const worker = new InboundWorker(queue, { user: slackUser, open: async () => ({ channel }) },
      async request => {
        if (request.channel !== channel) return { messages: [] };
        if (!failed) {
          failed = true;
          throw new ReplayRateLimited(Date.now() - 1);
        }
        return { messages: [request.thread
          ? { ...common, ts: offline, thread, text: "Offline" }
          : { ...common, ts: thread, text: "Riker: question" }] };
      }, 14 * 86_400_000, () => createInboundRouter(provider, 14 * 86_400_000), () => true);
    worker.setConnected(true);
    await worker.tick();
    expect(await comments()).toHaveLength(0);
    await worker.tick();
    expect(await comments()).toHaveLength(1);
    await worker.tick();
    const rows = await comments();
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.content.includes("@[Riker]"))).toBe(true);
  });

  it("holds a follow-up while delivery of its named DM root is backing off", async () => {
    const thread = timestamp();
    const common = { channel, originalAt: new Date(), user: slackUser, directMessage: true, raw: {} };
    await queue.persist({ ...common, ts: thread, text: "Riker: question" });
    await queue.persist({ ...common, ts: timestamp(), thread, text: "Follow-up" });
    const handle = createInboundRouter(provider, 14 * 86_400_000);
    await queue.drain((event, tx) => {
      if (event.message.ts === thread) throw new Error("Transient root failure");
      return handle(event, tx);
    }, [], () => true);
    expect(await comments()).toHaveLength(0);
    await db.externalInboundEvent.updateMany({ where: { channel, ts: thread }, data: { retryAt: new Date(0) } });
    await queue.drain(handle, [], () => true);
    const rows = await comments();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.content).toContain("@[Riker]");
      expect(marker(row.content).approvalEligible).toBe(false);
    }
  });

  it("replays both unanswered named threads on reconnect without granting approval", async () => {
    const roots = [timestamp(), timestamp()];
    for (const ts of roots) await receive("Riker: question", { ts });
    const worker = new InboundWorker(queue, { user: slackUser, open: async () => ({ channel }) },
      async request => {
        const { thread } = request;
        if (request.channel !== channel || !thread || !roots.includes(thread)) return { messages: [] };
        return { messages: [{ channel, ts: timestamp(), thread, originalAt: new Date(),
          text: "Offline " + thread, user: slackUser, directMessage: true, raw: {} }] };
      }, 14 * 86_400_000, () => createInboundRouter(provider, 14 * 86_400_000), () => true);
    worker.setConnected(true);
    await worker.tick();
    const replies = (await comments()).filter(row => row.content.includes("> Offline"));
    expect(replies).toHaveLength(2);
    for (const row of replies) {
      expect(row.content).toContain("@[Riker]");
      expect(marker(row.content)).toMatchObject({ late: true, approvalEligible: false });
    }
  });

  it("backfills a question and its follow-up from the same outage without a second reconnect", async () => {
    const thread = timestamp();
    const common = { channel, originalAt: new Date(), user: slackUser, directMessage: true, raw: {} };
    const worker = new InboundWorker(queue, { user: slackUser, open: async () => ({ channel }) },
      async request => {
        if (request.channel !== channel) return { messages: [] };
        return { messages: [request.thread
          ? { ...common, ts: timestamp(), thread, text: "Offline follow-up" }
          : { ...common, ts: thread, text: "Riker: question" }] };
      }, 14 * 86_400_000, () => createInboundRouter(provider, 14 * 86_400_000), () => true);
    worker.setConnected(true);
    await worker.tick();
    await worker.tick();
    await worker.tick();
    const rows = await comments();
    expect(rows).toHaveLength(2);
    const reply = rows.find(row => row.content.includes("> Offline follow-up"))!;
    expect(reply.content).toContain("@[Riker]");
    expect(marker(reply.content)).toMatchObject({ late: true, approvalEligible: false });
  });

  it("keeps the named recipient when another agent answers the same question", async () => {
    const thread = timestamp();
    await receive("Riker: check", { ts: thread });
    const [question] = await comments();
    await answer(bob.uuid, question.uuid);
    await drainAdminRelays(provider, () => true);
    await receive("Follow-up", { thread });
    const followUp = (await comments()).find(row => row.content.includes("> Follow-up"))!;
    expect(followUp.content).toContain("@[Bob]");
    expect(followUp.content).toContain("@[Riker]");
    expect(marker(followUp.content).approvalEligible).toBe(true);
  });

  it("does not revive a named question after the subscription window", async () => {
    const thread = timestamp();
    await receive("Riker: old question", { ts: thread, originalAt: new Date(Date.now() - 15 * 86_400_000) }, true);
    await receive("Expired reply", { thread });
    await receive("Still expired", { thread });
    const replies = (await comments()).filter(row => row.content.includes("expired") || row.content.includes("Expired"));
    expect(replies).toHaveLength(2);
    for (const row of replies) {
      expect(row.content).toContain("@[Bob]");
      expect(marker(row.content).approvalEligible).toBe(false);
    }
  });

  async function externalComms() {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", slackUser);
    return db.agent.upsert({
      where: { companyUuid_builtInKind: { companyUuid, builtInKind: "external_comms" } },
      create: { companyUuid, name: "External comms", builtInKind: "external_comms" }, update: {},
    });
  }

  it("relays an External comms mention to the mapped admin without a feedback loop, and nothing for the retired Slack agent", async () => {
    const thread = timestamp();
    await receive("Hello", { ts: thread });
    const actor = await externalComms();
    for (const [name, uuid] of [["External comms", actor.uuid], ["Slack", "779eb532-996c-41b8-880e-38a9014aed20"]]) {
      await createComment({
        companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
        content: "@[" + name + "](agent:" + uuid + ") Answer",
      });
      await drainAdminRelays(provider, () => true);
    }
    await answer(actor.uuid);
    expect(await db.externalAdminRelay.count({ where: { companyUuid } })).toBe(1);
    expect(destinations()).toEqual([{ channel, thread }]);
  });

  it("starts a new thread after 24 hours and still warns about deploy items", async () => {
    await receive("Question");
    await db.externalAdminThread.updateMany({ where: { companyUuid }, data: { lastSentAt: new Date(0) } });
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    await answer();
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([{ channel }]);
    expect(send.mock.calls[0][0].text).toContain(`to approve a deploy, answer in ${PRODUCT_NAME}`);
    const root = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    expect(root.thread).not.toBe(root.questionTs);
    await answer();
    await drainAdminRelays(provider, () => true);
    expect(destinations()[1]).toEqual({ channel, thread: root.thread });
    expect(send.mock.calls[1][0].text).not.toContain("approve a deploy");
  });

  it("reminds once per deploy conversation, also when a second agent answers in it", async () => {
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    await receive("Riker: ready?");
    const [question] = await comments();
    for (const author of [riker, bob]) {
      await answer(author.uuid, question.uuid);
      await drainAdminRelays(provider, () => true);
    }
    expect(new Set(destinations().map(destination => JSON.stringify(destination))).size).toBe(1);
    expect(send.mock.calls.map(([request]) => request.text.includes("to approve a deploy"))).toEqual([true, false]);
  });

  it("routes named admin DMs and preserves information-only messages", async () => {
    await receive("Riker: please check");
    await receive("Missing: check");
    await receive("Check again");
    await receive("Riker: Yes", { user: "UUNMAPPED" });
    const rows = await comments();
    expect(rows).toHaveLength(4);
    const named = rows.find(row => row.content.includes("> please check"))!;
    const unknown = rows.find(row => row.content.includes("> Missing: check"))!;
    const plain = rows.find(row => row.content.includes("> Check again"))!;
    const unmapped = rows.find(row => row.content.includes("> Riker: Yes"))!;
    expect(named.content).toContain("@[Riker](agent:" + riker.uuid + ")");
    expect(unknown.content).toContain("Using the default destination");
    for (const row of [unknown, plain, unmapped]) expect(row.content).toContain("@[Bob](agent:" + bob.uuid + ")");
    expect(marker(named.content)).toMatchObject({ adminMapped: true, approvalEligible: false });
    expect(marker(unmapped.content)).toMatchObject({ adminMapped: false, approvalEligible: false });
    expect(send).not.toHaveBeenCalled();
  });

  it("expires quiet Slack thread routes without renewing them on default DM delivery", async () => {
    const staleTarget = await db.task.create({ data: {
      companyUuid, projectUuid, title: "Old thread target", createdByUuid: bob.uuid,
    } });
    const createdAt = new Date(Date.now() - 15 * 86_400_000);
    const thread = String(Math.floor(+createdAt / 1000)) + ".000001";
    for (const destination of [channel, groupChannel]) {
      await db.externalPost.create({ data: {
        provider: "slack", channel: destination, ts: thread, companyUuid, agentUuid: riker.uuid,
        entityType: "task", entityUuid: staleTarget.uuid, createdAt,
      } });
      await db.externalThreadSubscription.create({ data: {
        provider: "slack", channel: destination, thread, companyUuid, agentUuid: riker.uuid,
        entityType: "task", entityUuid: staleTarget.uuid, subscribedAt: createdAt,
      } });
    }

    await receive("Old channel reply", { channel: groupChannel, thread });
    await receive("First DM reply", { thread });
    await receive("Next DM reply", { thread });

    const delivered = await comments();
    expect(delivered).toHaveLength(2);
    expect(delivered.every(row => marker(row.content).approvalEligible === false)).toBe(true);
    expect(delivered.map(row => row.content)).toEqual(expect.arrayContaining([
      expect.stringContaining("First DM reply"),
      expect.stringContaining("Next DM reply"),
    ]));
    expect(await db.comment.count({ where: { companyUuid, targetUuid: staleTarget.uuid } })).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a new cross-entity subscription informational when the root route expired", async () => {
    const { ts: thread } = await postRoot();
    const expiredAt = new Date(Date.now() - 15 * 86_400_000);
    await db.externalPost.update({
      where: { provider_channel_ts: { provider: "slack", channel: groupChannel, ts: thread } },
      data: { createdAt: expiredAt },
    });
    await db.externalThreadSubscription.updateMany({
      where: { provider: "slack", companyUuid, channel: groupChannel, thread },
      data: { subscribedAt: expiredAt },
    });
    const other = await db.task.create({ data: {
      companyUuid, projectUuid, title: "New subscriber target", createdByUuid: bob.uuid,
    } });
    await provider.subscribe({ channel: groupChannel, thread,
      route: { companyUuid, agentUuid: riker.uuid, entityType: "task", entityUuid: other.uuid } });

    await receive("Yes", { channel: groupChannel, thread });

    expect(await comments()).toHaveLength(0);
    const { comments: replies } = await listComments({ companyUuid, targetType: "task", targetUuid: other.uuid });
    expect(replies).toHaveLength(1);
    expect(marker(replies[0].content)).toMatchObject({ adminMapped: true, approvalEligible: false });
  });

  it("reminds in the first comment when the agent's own post started the deploy conversation", async () => {
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    const { messageId: thread } = await postExternal(provider, {
      type: "agent", companyUuid, actorUuid: bob.uuid, agentName: bob.name, ownerUuid: adminUuid, roles: [], permissions: ["task:read"],
    }, { channel }, "Ready to deploy?", { provider: "slack", entity: { type: "task", uuid: taskUuid }, channel, ts: null, permalink: null });
    await receive("Approved", { thread });
    send.mockClear();
    for (let count = 0; count < 2; count++) {
      await answer();
      await drainAdminRelays(provider, () => true);
    }
    expect(destinations()).toEqual([{ channel, thread }, { channel, thread }]);
    expect(send.mock.calls.map(([request]) => request.text.includes("to approve a deploy"))).toEqual([true, false]);
  });

  it("never lets a deploy reply approve, tells the agent so, and answers nothing", async () => {
    const { ts } = await postRoot();
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    send.mockClear();
    await receive("Approved", { channel: groupChannel, thread: ts });
    const [row] = await comments();
    expect(marker(row.content)).toMatchObject({ adminMapped: true, isDeploy: true, approvalEligible: false });
    expect(row.content).toContain("\n\nNot a deploy approval. Use the designated deployment approval process.\n\n");
    expect(await db.task.findUnique({ where: { uuid: taskUuid } })).toMatchObject({ status: "open", isDeploy: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("posts one failure in the original Slack thread if the linked entity was deleted", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
    const { ts } = await postRoot();
    await db.task.delete({ where: { uuid: taskUuid } });
    send.mockClear();
    await receive("Yes", { channel: groupChannel, thread: ts });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ destination: { channel: groupChannel, thread: ts }, text: expect.stringContaining(":x:") });
  });

  it("keeps mapped admins without current project access informational", async () => {
    const { ts } = await postRoot();
    const member = await db.user.create({ data: { companyUuid, oidcSub: "viewer-test", name: "Project admin" } });
    await db.projectMember.create({ data: {
      companyUuid, projectUuid, userUuid: member.uuid, role: "admin", addedByUuid: member.uuid,
    } });
    await db.agent.update({ where: { uuid: bob.uuid }, data: { ownerUuid: member.uuid } });
    await db.project.update({ where: { uuid: projectUuid }, data: { visibility: "private" } });
    await receive("Approve", { channel: groupChannel, thread: ts });
    const [row] = await comments();
    expect(marker(row.content)).toMatchObject({ adminMapped: true, approvalEligible: false });
  });

  it("does not expose a private project to a mapped admin through an External comms mention", async () => {
    const actor = await externalComms();
    const member = await db.user.create({ data: { companyUuid, oidcSub: "private-member", name: "Member" } });
    await db.project.update({ where: { uuid: projectUuid }, data: { visibility: "private" } });
    await db.projectMember.create({ data: {
      companyUuid, projectUuid, userUuid: member.uuid, role: "admin", addedByUuid: member.uuid,
    } });
    await db.agent.update({ where: { uuid: bob.uuid }, data: { ownerUuid: member.uuid } });
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[External comms](agent:" + actor.uuid + ") Private",
    });
    await drainAdminRelays(provider, () => true);
    expect(send).not.toHaveBeenCalled();
  });

  it("relays an External comms mention in a private project the admin can see", async () => {
    const actor = await externalComms();
    await db.project.update({ where: { uuid: projectUuid }, data: { visibility: "private" } });
    await db.projectMember.create({ data: {
      companyUuid, projectUuid, userUuid: adminUuid, role: "admin", addedByUuid: adminUuid,
    } });

    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[External comms](agent:" + actor.uuid + ") Please confirm.",
    });

    await drainAdminRelays(provider, () => true);
    await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      destination: { channel }, displayName: "Bob", text: expect.stringContaining("\n\n@External comms Please confirm.\n\n"),
    }));
  }, 10_000);

  it("retries a failed admin recipient after restart without resending a successful recipient", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    const another = await db.user.create({ data: { companyUuid, oidcSub: "another-admin", workspaceAdmin: true } });
    await db.externalUserIdentity.create({ data: {
      provider: "slack", companyUuid, userUuid: another.uuid, externalUser: "UANOTHER",
    } });
    const anotherChannel = "DSECOND" + randomUUID().replace(/-/g, "");
    channels.push(anotherChannel);
    provider.openDirectMessage = async externalUser => externalUser === "UANOTHER" ? anotherChannel : channel;
    send.mockImplementation(async ({ destination }) => {
      const id = "channel" in destination ? destination.channel : channel;
      if (id === anotherChannel) throw new Error("transient Slack rejection");
      return { channel: id, ts: timestamp() };
    });

    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") @[Other](user:" + another.uuid + ") Please confirm.",
    });
    await drainAdminRelays(provider, () => true);
    expect(await db.externalPost.count({ where: { companyUuid } })).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);

    const restartedSend = vi.fn(async ({ destination }: SendRequest) => ({
      channel: "channel" in destination ? destination.channel : channel, ts: timestamp(),
    }));
    const restarted = { ...provider, send: restartedSend, findRelayedMessage: async () => undefined };
    await drainAdminRelays(restarted, () => true);
    expect(restartedSend).not.toHaveBeenCalled();
    await db.externalAdminRelay.updateMany({
      where: { companyUuid, nextAttemptAt: { not: null } }, data: { nextAttemptAt: new Date(0) },
    });
    await drainAdminRelays(restarted, () => true);
    await drainAdminRelays(restarted, () => true);
    expect(restartedSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ destination: { channel: anotherChannel } }));
    expect(await db.externalPost.count({ where: { companyUuid } })).toBe(2);
  });

  it("cancels a queued relay when the recipient loses admin permissions", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") Please confirm.",
    });
    expect(await db.externalAdminRelay.count({ where: { companyUuid } })).toBe(1);
    await db.user.update({ where: { uuid: adminUuid }, data: { workspaceAdmin: false } });
    await drainAdminRelays(provider, () => true);
    expect(send).not.toHaveBeenCalled();
    expect(await db.externalAdminRelay.count({ where: { companyUuid, nextAttemptAt: { not: null } } })).toBe(0);
  });

  it("skips new and pending relays outside the configured Slack workspace", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    const mention = () => createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") Please confirm.",
    });
    await mention();
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", randomUUID());
    await mention();
    expect(await db.externalAdminRelay.count({ where: { companyUuid } })).toBe(1);
    await drainAdminRelays(provider, () => true);
    expect(send).not.toHaveBeenCalled();
    expect(await db.externalAdminRelay.count({ where: { companyUuid, nextAttemptAt: { not: null } } })).toBe(0);
  });

  it("preserves queued relays while Slack workspace configuration is unavailable", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") Please confirm.",
    });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", undefined);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", undefined);
    await drainAdminRelays(provider, () => true);
    expect(send).not.toHaveBeenCalled();
    expect(await db.externalAdminRelay.count({ where: { companyUuid, nextAttemptAt: { not: null } } })).toBe(1);

    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + taskUuid);
    await drainAdminRelays(provider, () => true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("recovers an accepted Slack send after restart without posting it twice", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    const receipt = { channel, ts: timestamp() };
    send.mockRejectedValueOnce(new Error("Slack accepted the message but its response was lost"));
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") Please confirm.",
    });
    await drainAdminRelays(provider, () => true);
    expect(await db.externalPost.count({ where: { companyUuid } })).toBe(0);
    const { sendId } = send.mock.calls[0][0];
    expect(sendId).toEqual(expect.any(String));

    const restarted = { ...provider, findRelayedMessage: vi.fn(async () => receipt) };
    await db.externalAdminRelay.updateMany({
      where: { companyUuid, nextAttemptAt: { not: null } }, data: { nextAttemptAt: new Date(0) },
    });
    await drainAdminRelays(restarted, () => true);
    await drainAdminRelays(restarted, () => true);
    expect(restarted.findRelayedMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ channel, sendId }),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.externalPost.count({ where: { companyUuid, ts: receipt.ts } })).toBe(1);
  });

  it("holds later mentions in the same Slack stream during an ambiguous send", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    const receipt = { channel, ts: timestamp() };
    send.mockRejectedValueOnce(new Error("Slack accepted the first mention but its response was lost"));
    const mention = (content: string) => createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") " + content,
    });
    const older = await mention("First.");
    const newer = await mention("Second.");
    await drainAdminRelays(provider, () => true);
    await drainAdminRelays(provider, () => true);

    expect(send).toHaveBeenCalledTimes(1);
    const pending = await db.externalAdminRelay.findFirstOrThrow({ where: { commentUuid: newer.uuid } });
    expect(pending.attemptedAt).toBeNull();

    const restarted = { ...provider, findRelayedMessage: vi.fn(async () => receipt) };
    await db.externalAdminRelay.updateMany({
      where: { commentUuid: older.uuid }, data: { nextAttemptAt: new Date(0) },
    });
    await drainAdminRelays(restarted, () => true);
    await drainAdminRelays(restarted, () => true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({ destination: { channel, thread: receipt.ts } });
    expect(await db.externalPost.count({ where: { companyUuid } })).toBe(2);
  });

  it("recovers all queued replies when a deleted root has several question timestamps", async () => {
    const thread = timestamp();
    await receive("Question", { ts: thread });
    await answer();
    const followUp = timestamp();
    await receive("Follow-up", { thread, ts: followUp });
    await answer();
    send.mockRejectedValueOnce(new ExternalThreadUnavailable(channel, thread));
    await drainAdminRelays(provider, () => true);
    await drainAdminRelays(provider, () => true);
    const replacement = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    expect(replacement.questionTs).toBe(followUp);
    expect(replacement.thread).not.toBe(thread);
    await drainAdminRelays(provider, () => true);
    expect(destinations()).toEqual([{ channel, thread }, { channel }, { channel, thread: replacement.thread }]);
  });

  it("replaces a deleted admin DM root and waits out a rate limit when the provider comes from another bundle", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.resetModules();
    const other = await import("../provider");
    expect(other.ReplayRateLimited).not.toBe(ReplayRateLimited);
    const mention = (content: string) => createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") " + content,
    });
    await mention("Open a thread.");
    await drainAdminRelays(provider, () => true);
    const original = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    const { uuid: commentUuid } = await mention("Continue the thread.");
    const relay = () => db.externalAdminRelay.findFirstOrThrow({ where: { commentUuid } });

    send.mockRejectedValueOnce(new other.ExternalThreadUnavailable(channel, original.thread));
    await drainAdminRelays(provider, () => true);
    expect(await relay()).toMatchObject({ attemptedAt: null, thread: null });

    const retryAt = Date.now() + 600_000;
    send.mockRejectedValueOnce(new other.ReplayRateLimited(retryAt));
    await drainAdminRelays(provider, () => true);
    expect(await relay()).toMatchObject({ attemptedAt: null, nextAttemptAt: new Date(retryAt) });
    expect(destinations()).toEqual([{ channel }, { channel, thread: original.thread }, { channel }]);
  });

  it.each(["send", "receipt lookup"])("replaces a deleted admin DM root after a definitive %s error", async failure => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    const mention = (content: string) => createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: bob.uuid,
      content: "@[Admin](user:" + adminUuid + ") " + content,
    });
    await mention("Open a thread.");
    await drainAdminRelays(provider, () => true);
    const original = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    const missing = new ExternalThreadUnavailable(channel, original.thread);
    const older = await mention("Continue the thread.");
    const newer = await mention("Follow up.");
    send.mockRejectedValueOnce(failure === "send" ? missing : new Error("Response lost"));
    await drainAdminRelays(provider, () => true);
    if (failure === "receipt lookup") {
      await db.externalAdminRelay.updateMany({
        where: { commentUuid: older.uuid }, data: { nextAttemptAt: new Date(0) },
      });
      await drainAdminRelays({
        ...provider, findRelayedMessage: async () => { throw missing; },
      }, () => true);
    }
    const reset = await db.externalAdminRelay.findFirstOrThrow({ where: { commentUuid: older.uuid } });
    expect(reset).toMatchObject({ attemptedAt: null, thread: null });

    await drainAdminRelays(provider, () => true);
    const replacement = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    expect(replacement.thread).not.toBe(original.thread);
    await drainAdminRelays(provider, () => true);
    expect(send.mock.calls.map(([request]) => request.destination)).toEqual([
      { channel }, { channel, thread: original.thread }, { channel }, { channel, thread: replacement.thread },
    ]);
    expect(await db.externalAdminRelay.findFirstOrThrow({ where: { commentUuid: newer.uuid } }))
      .toMatchObject({ nextAttemptAt: null });
  });

  it("relays actual comment mentions to admin as the author and reuses the open DM thread", async () => {
    const actor = await externalComms();
    const mention = (content: string) => createComment({
      targetType: "task", targetUuid: taskUuid, companyUuid, authorType: "agent", authorUuid: bob.uuid, content,
    });
    await mention("@[Admin](user:" + adminUuid + ") Please confirm.");
    await drainAdminRelays(provider, () => true);
    const root = await db.externalAdminThread.findFirstOrThrow({ where: { companyUuid } });
    await mention("@[External comms](agent:" + actor.uuid + ") Following up.");
    await drainAdminRelays(provider, () => true);
    expect(await db.externalPost.count({ where: { companyUuid } })).toBe(2);
    const taskUrl = "https://chorus.example.test/projects/" + projectUuid + "/tasks/" + taskUuid + "?tab=activity";
    expect(send.mock.calls[0][0]).toMatchObject({
      destination: { channel }, displayName: "Bob",
      text: "*Bob* on task <" + taskUrl + "|External routing>:\n\n@Admin Please confirm.\n\n_Reply in this thread to answer Bob._",
    });
    expect(send.mock.calls[1][0]).toMatchObject({
      destination: { channel, thread: root.thread }, displayName: "Bob", text: "@External comms Following up.",
    });
    await receive("Yes", { thread: root.thread });
    const row = (await comments()).find(entry => entry.author.builtInKind === "external_comms")!;
    expect(row.content).toContain("> Yes");
    expect(marker(row.content)).toMatchObject({ adminMapped: true, approvalEligible: true });
    expect(send).toHaveBeenCalledTimes(2);
  });

  describe("user notices", () => {
    const link = "<https://chorus.example.test/pending|";
    const OPTIONS = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
    type Kind = "approval_request" | "pending_summary";

    beforeEach(() => {
      vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
      // Summaries are due since midnight, so the tests run at any time of day.
      vi.stubEnv("PENDING_DIGEST_HOUR", "0");
    });
    afterEach(() => vi.useRealTimers());

    const raise = async (question = "Combine the PRs?", addressees = [adminUuid], targetUuid = taskUuid) => (await createRequest({
      companyUuid, actor: { type: "agent", uuid: riker.uuid }, targetType: "task", targetUuid, question, options: OPTIONS,
      addressees: addressees.map(uuid => ({ type: "user", uuid })),
    })).request;
    const asAdmin = () => ({ type: "user" as const, companyUuid, actorUuid: adminUuid, workspaceAdmin: true });
    const drain = (using = provider) => drainUserNotices(using, () => true);
    const notices = () => db.externalUserNotice.findMany({ where: { companyUuid }, orderBy: { createdAt: "asc" } });
    const retryNow = () => db.externalUserNotice.updateMany({
      where: { companyUuid, nextAttemptAt: { not: null } }, data: { nextAttemptAt: new Date(0) },
    });
    const enqueueSummaries = () => enqueuePendingSummaries(new Date());
    const texts = () => send.mock.calls.map(([request]) => request.text);
    /** Raised yesterday, with its own message already out of the way. */
    async function raiseEarlier(question?: string, hoursAgo = 48, targetUuid?: string) {
      const request = await raise(question, undefined, targetUuid);
      await db.approvalRequest.update({ where: { uuid: request.uuid }, data: { createdAt: new Date(Date.now() - hoursAgo * 3_600_000) } });
      await db.externalUserNotice.deleteMany({ where: { companyUuid, kind: "approval_request" } });
      return request;
    }
    async function queueNotice(kind: Kind) {
      if (kind === "approval_request") return raise();
      const request = await raiseEarlier();
      await enqueueSummaries();
      return request;
    }
    async function sendNotice(kind: Kind) {
      const request = await queueNotice(kind);
      await drain();
      expect(send).toHaveBeenCalledTimes(1);
      const [{ ts }] = await notices();
      send.mockClear();
      return { request, thread: ts! };
    }
    const replies = async () => (await comments()).filter(row => row.author.builtInKind === "external_comms");
    const replyWith = async (text: string) => (await replies()).find(row => row.content.includes("> " + text))!;
    const mentions = (content: string, agent: { uuid: string }) => content.includes("(agent:" + agent.uuid + ")");

    describe("for a new request", () => {
      it("messages each addressed, linked admin who can see the project, once", async () => {
        const person = async (name: string, data: object, linked = true) => {
          const { uuid } = await db.user.create({ data: { companyUuid, oidcSub: name, name, workspaceAdmin: true, ...data } });
          if (linked) await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: uuid, externalUser: "U" + name } });
          return uuid;
        };
        const secret = await db.project.create({ data: { companyUuid, name: "Secret", visibility: "private" } });
        const second = await person("SECOND", {});
        const notAdmin = await person("NOTADMIN", { workspaceAdmin: false });
        const unlinked = await person("UNLINKED", {}, false);
        const outsider = await person("OUTSIDER", {});
        const losesAccess = await person("LOSESACCESS", {});
        await person("NOTADDRESSED", {});
        for (const userUuid of [adminUuid, second, notAdmin, unlinked, losesAccess]) {
          await db.projectMember.create({ data: { companyUuid, projectUuid: secret.uuid, userUuid, role: "viewer" } });
        }
        await db.task.update({ where: { uuid: taskUuid }, data: { projectUuid: secret.uuid } });
        provider.openDirectMessage = async user => channel + user;

        await expect(raise("Hidden?", [outsider])).rejects.toThrow("access to this project");
        const addressees = [adminUuid, second, notAdmin, unlinked, losesAccess];
        await raise("Combine the PRs?", addressees);
        await raise("Combine the PRs?", addressees);
        await db.projectMember.deleteMany({ where: { userUuid: losesAccess } });
        await Promise.all([drain(), drain()]);
        await drain();

        expect(send.mock.calls.map(([request]) => request.destination)).toHaveLength(2);
        expect(new Set(destinations().map(to => "channel" in to && to.channel))).toEqual(new Set([channel + slackUser, channel + "USECOND"]));
        const first = (await notices()).find(notice => notice.userUuid === adminUuid)!;
        expect(send.mock.calls.map(([request]) => request)).toContainEqual({
          destination: { channel: channel + slackUser }, displayName: "Riker", iconUrl: expect.stringContaining("seed=Riker"),
          text: "*Riker* needs a decision on task <https://chorus.example.test/projects/" + secret.uuid + "/tasks/" + taskUuid
            + "|External routing>:\n\n> Combine the PRs?\n\n" + link + "Answer on the Pending page>",
          sendId: first.uuid,
        });
      });

      it.each<[string, (uuid: string) => Promise<unknown>]>([
        ["answered", uuid => answerRequest({ auth: asAdmin(), requestUuid: uuid, optionId: "yes" })],
        ["withdrawn", uuid => withdrawRequest({ companyUuid, actor: { type: "agent", uuid: riker.uuid }, requestUuid: uuid })],
        ["on a closed task", () => db.task.update({ where: { uuid: taskUuid }, data: { status: "closed" } })],
        ["on a deployment", () => db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } })],
        ["for a former admin", () => db.user.update({ where: { uuid: adminUuid }, data: { workspaceAdmin: false } })],
      ])("sends nothing when the request is %s before the message goes out", async (_case, change) => {
        await change((await raise()).uuid);
        await drain();
        expect(send).not.toHaveBeenCalled();
        expect(await notices()).toMatchObject([{ nextAttemptAt: null, ts: null }]);
      });

      it("escapes the agent's text", async () => {
        await raise("<!channel> <@U1> <https://evil.test|ok> [ok](https://evil.test) & go?");
        await drain();
        expect(texts()[0]).toContain(
          "> &lt;!channel&gt; &lt;@U1&gt; &lt;https:\u200b//evil.\u200btest|ok&gt; [ok](https:\u200b//evil.\u200btest) &amp; go?\n",
        );
      });

      it.each([["Slack off", "EXTERNAL_COMMS_SLACK_ENABLED", "false"], ["PGlite", "CHORUS_USE_PGLITE", "1"]])(
        "raises and answers without a message or an error with %s", async (_case, name, value) => {
          vi.stubEnv(name, value);
          log.error.mockClear();
          log.warn.mockClear();
          const { uuid } = await raise();
          expect(await answerRequest({ auth: asAdmin(), requestUuid: uuid, optionId: "yes" })).toMatchObject({ status: "answered" });
          await raiseEarlier("Another?");
          await enqueueSummaries();
          expect(await notices()).toEqual([]);
          expect(log.error).not.toHaveBeenCalled();
          expect(log.warn).not.toHaveBeenCalled();
        },
      );
    });

    describe.each<Kind>(["approval_request", "pending_summary"])("sending a %s", kind => {
      it.each(["the record", "the response"])("does not send twice when %s is lost, even if it is no longer due", async lost => {
        const { uuid } = await queueNotice(kind);
        const receipt = { channel, ts: timestamp() };
        if (lost === "the record") {
          send.mockImplementationOnce(async () => {
            vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("Chorus stopped after the send"));
            return receipt;
          });
        } else {
          send.mockRejectedValueOnce(new Error("Response lost"));
        }
        await drain();
        const [pending] = await notices();
        expect(pending).toMatchObject({ channel, ts: null, attemptedAt: expect.any(Date), nextAttemptAt: expect.any(Date) });

        await answerRequest({ auth: asAdmin(), requestUuid: uuid, optionId: "yes" });
        await retryNow();
        const findRelayedMessage = vi.fn(async () => receipt);
        await drain({ ...provider, findRelayedMessage });
        expect(findRelayedMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channel, sendId: pending.uuid }));
        expect(send).toHaveBeenCalledTimes(1);
        expect(await notices()).toMatchObject([{ ts: receipt.ts, nextAttemptAt: null }]);
      });

      it("retries a failed send, and checks for the first message only if it may have arrived", async () => {
        await queueNotice(kind);
        const findRelayedMessage = vi.fn(async () => undefined);
        const using = { ...provider, findRelayedMessage, isDefinitiveSendRejection: (error: unknown) => error instanceof ReplayRateLimited };
        const retryAt = Date.now() + 60_000;
        send.mockRejectedValueOnce(new ReplayRateLimited(retryAt)).mockRejectedValueOnce(new Error("Timed out"));
        await drain(using);
        expect(await notices()).toMatchObject([{ attemptedAt: null, nextAttemptAt: new Date(retryAt) }]);
        await retryNow();
        await db.externalUserNotice.updateMany({ where: { companyUuid }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
        await drain(using);
        expect(findRelayedMessage).not.toHaveBeenCalled();
        // It backs off as the notice gets older, up to 5 minutes.
        const wait = +(await notices())[0].nextAttemptAt! - Date.now();
        expect(wait).toBeGreaterThan(280_000);
        expect(wait).toBeLessThanOrEqual(300_000);
        await retryNow();
        await drain(using);
        await drain(using);
        expect(findRelayedMessage).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(3);
        expect(await notices()).toMatchObject([{ ts: expect.any(String), nextAttemptAt: null }]);
      });

      it("stays finished when a reply records it while the send fails", async () => {
        await queueNotice(kind);
        const receipt = { channel, ts: timestamp() };
        let recording: Promise<void> | undefined;
        send.mockImplementationOnce(async () => {
          const [notice] = await notices();
          const recorded = Promise.withResolvers<void>();
          recording = prisma.$transaction(async tx => {
            await recordNotice(tx, notice, receipt);
            recorded.resolve();
            await new Promise(resolve => setTimeout(resolve, 300));
          });
          await recorded.promise;
          throw new Error("Response lost");
        });
        await drain();
        await recording;
        expect(await notices()).toMatchObject([{ ts: receipt.ts, nextAttemptAt: null }]);
      });

      it("drops it when Slack is bound to another workspace", async () => {
        await queueNotice(kind);
        vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", randomUUID());
        await drain();
        expect(send).not.toHaveBeenCalled();
        expect(await notices()).toMatchObject([{ nextAttemptAt: null, ts: null }]);
      });
    });

    describe("daily summary", () => {
      it("lists the requests raised before the digest hour, oldest first, once a day", async () => {
        // One item can hold 10 open requests, so the 12 are on two tasks.
        const { uuid: otherTask } = await db.task.create({ data: { companyUuid, projectUuid, title: "Other", createdByUuid: bob.uuid } });
        for (let index = 1; index <= 12; index++) {
          await raiseEarlier("Question " + index + "?", 24 * (index + 1), index % 2 ? taskUuid : otherTask);
        }
        await raise("Raised after the digest hour?");
        await db.externalUserNotice.deleteMany({ where: { companyUuid } });
        const proposal = { companyUuid, projectUuid, status: "pending", inputType: "idea", createdByUuid: bob.uuid, createdByType: "agent" };
        const idea = await db.idea.create({ data: { companyUuid, projectUuid, title: "Idea", createdByUuid: adminUuid } });
        await db.proposal.create({ data: { ...proposal, title: "Approve me", inputUuids: [idea.uuid] } });

        await Promise.all([enqueueSummaries(), enqueueSummaries()]);
        await Promise.all([drain(), drain()]);
        await enqueueSummaries();
        await drain();
        expect(texts()).toEqual([[
          "*12 approval requests are waiting for your answer*",
          ...Array.from({ length: 10 }, (_, index) => "• Question " + (12 - index) + "? (Riker, " + (13 - index) + " days ago)"),
          "and 2 more",
          "Also waiting: 2 other items",
          "",
          link + "Open the Pending page>",
        ].join("\n")]);

        // The next day it is sent again.
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
        await enqueueSummaries();
        await drain();
        expect(send).toHaveBeenCalledTimes(2);
        expect(await db.notification.count({ where: { companyUuid } })).toBe(0);
      });

      const optOut = () => db.notificationPreference.create({
        data: { companyUuid, ownerType: "user", ownerUuid: adminUuid, pendingDigest: false },
      });

      it("is not queued without an earlier open request, or with the digest off", async () => {
        await raise("Raised after the digest hour?");
        await db.externalUserNotice.deleteMany({ where: { companyUuid } });
        await enqueueSummaries();
        expect(await notices()).toEqual([]);
        await raiseEarlier();
        await optOut();
        await enqueueSummaries();
        expect(await notices()).toEqual([]);
      });

      it.each<[string, (uuid: string) => Promise<unknown>]>([
        ["its last request is answered", uuid => answerRequest({ auth: asAdmin(), requestUuid: uuid, optionId: "yes" })],
        ["the digest is turned off", optOut],
        ["the day is over", async () => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 }); }],
      ])("is not sent once %s", async (_case, change) => {
        const { uuid } = await queueNotice("pending_summary");
        await change(uuid);
        await drain();
        expect(send).not.toHaveBeenCalled();
        expect(await notices()).toMatchObject([{ nextAttemptAt: null, ts: null }]);
      });

      it("reaches the other admins when one list cannot be read", async () => {
        const { uuid } = await db.user.create({ data: { companyUuid, oidcSub: "second", name: "Second", workspaceAdmin: true } });
        await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: uuid, externalUser: "USECOND" } });
        const request = await raise("Both?", [adminUuid, uuid]);
        await db.approvalRequest.update({ where: { uuid: request.uuid }, data: { createdAt: new Date(0) } });
        await db.externalUserNotice.deleteMany({ where: { companyUuid } });
        const failure = vi.spyOn(db.notificationPreference, "findFirst").mockRejectedValueOnce(new Error("Read failed"));
        await enqueueSummaries();
        failure.mockRestore();
        expect(await notices()).toHaveLength(1);
        await enqueueSummaries();
        expect(await notices()).toHaveLength(2);
      });
    });

    it("follows a request from its link message to the answer, then sums up the open ones once the next day", async () => {
      vi.stubEnv("PENDING_DIGEST_HOUR", "9");
      await db.daemonConnection.create({ data: {
        companyUuid, agentUuid: riker.uuid, clientType: "claude_code", status: "online", host: "test", cwd: "/test", lastSeenAt: new Date(),
      } });
      const request = await raise("Combine the PRs?");
      await drain();
      await drain();
      expect(texts()).toEqual([expect.stringMatching(/> Combine the PRs\?\n\n<https:\/\/chorus\.example\.test\/pending\|/)]);
      const [{ ts: thread }] = await notices();
      send.mockClear();

      await receive("Yes", { thread: thread! });
      expect(marker((await replyWith("Yes")).content).approvalEligible).toBe(false);
      expect(send.mock.calls.map(([reply]) => reply)).toEqual([{
        destination: { channel, thread }, text: expect.stringContaining("A reply here doesn't answer a request."),
      }]);
      const answers = () => db.notification.findMany({ where: { companyUuid, approvalRequestUuid: request.uuid, recipientUuid: riker.uuid } });
      expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid: request.uuid } })).toMatchObject({ status: "open" });
      expect(await answers()).toEqual([]);

      await answerRequest({ auth: asAdmin(), requestUuid: request.uuid, optionId: "yes", note: "Go ahead" });
      const [answered, ...others] = await answers();
      expect(others).toEqual([]);
      expect(answered).toMatchObject({ action: "mentioned", recipientType: "agent", actorUuid: adminUuid });
      expect(answered.message).toContain("Answer: Yes (answer ID: yes)");
      expect(answered.message).toContain("Note: Go ahead");
      expect(await db.daemonSessionTurn.count({ where: { wakeNotificationUuid: answered.uuid } })).toBe(1);

      await raise("Rename the page?");
      await raise("Keep both charts?");
      await drain();
      send.mockClear();

      // The digest visits every active user, and other test files share this database.
      const findUsers = db.user.findMany.bind(db.user);
      const users = vi.spyOn(db.user, "findMany").mockImplementation(((args: Parameters<typeof findUsers>[0]) => (
        findUsers({ ...args, where: { ...args?.where, companyUuid } })
      )) as typeof db.user.findMany);
      const tick = async (hour: number, minute: number) => {
        const now = new Date();
        now.setHours(hour, minute, 0, 0);
        vi.setSystemTime(now);
        const { status } = await runPendingDigest();
        await drain();
        return status;
      };
      try {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
        expect(await tick(8, 59)).toBe("too_early");
        expect(send).not.toHaveBeenCalled();
        expect(await tick(9, 5)).toBe("ran");
        expect(texts()).toEqual([expect.stringMatching(/^\*2 approval requests are waiting for your answer\*\n• Rename the page\? .*\n• Keep both charts\? /)]);
        expect(await tick(10, 5)).toBe("ran");
        expect(send).toHaveBeenCalledTimes(1);
        // The in-app digest keeps its own once-a-day message.
        expect(await db.notification.count({ where: { companyUuid, action: "pending_digest" } })).toBe(1);
      } finally {
        users.mockRestore();
      }
    });

    it("sends a reply to the asking agent when the notice is recorded between the router's reads", async () => {
      await raise();
      const [notice] = await notices();
      const receipt = { channel, ts: timestamp() };
      const locked = Promise.withResolvers<void>();
      const recording = prisma.$transaction(async tx => {
        // The router has found no root post by the time it waits for this lock.
        await tx.$executeRaw`LOCK TABLE "ExternalUserNotice" IN ACCESS EXCLUSIVE MODE`;
        locked.resolve();
        await new Promise(resolve => setTimeout(resolve, 500));
        await recordNotice(tx, notice, receipt);
      });
      await locked.promise;
      await receive("Yes", { thread: receipt.ts });
      await recording;
      expect(mentions((await replyWith("Yes")).content, riker)).toBe(true);
    });

    it("never approves under a notice without a record", async () => {
      const thread = timestamp();
      provider.ownThreadRoute = async () => ({ sendId: randomUUID() });
      await provider.subscribe({ channel, thread, route: { companyUuid, agentUuid: bob.uuid, entityType: "task", entityUuid: taskUuid } });
      await receive("Approved", { thread });
      expect(marker((await replyWith("Approved")).content)).toMatchObject({ adminMapped: true, approvalEligible: false });
      expect(texts()).toEqual([expect.stringContaining("A reply here doesn't answer a request.")]);
      expect(await db.externalAdminThread.count({ where: { companyUuid } })).toBe(0);
    });

    describe.each<Kind>(["approval_request", "pending_summary"])("replies under a %s", kind => {
      // A request reply goes to the agent that asked, a summary reply to the default agent.
      const receiver = () => kind === "approval_request" ? riker : bob;

      it("never answer or approve, and point to Chorus", async () => {
        const { request, thread } = await sendNotice(kind);
        // Replies sent while Chorus is offline are read when it reconnects.
        expect(await queue.subscriptions(new Date(0))).toContainEqual({ channel, thread });
        await receive("Yes", { thread });
        // An agent that joins the thread later does not make it an approval thread.
        await provider.subscribe({ channel, thread, route: { companyUuid, agentUuid: bob.uuid, entityType: "task", entityUuid: taskUuid } });
        await receive("Approved", { thread });

        for (const text of ["Yes", "Approved"]) {
          const { content } = await replyWith(text);
          expect(marker(content)).toMatchObject({ adminMapped: true, approvalEligible: false });
          expect(content).toContain("It does not answer a request.");
          expect(mentions(content, receiver())).toBe(true);
        }
        if (kind === "approval_request") expect((await replyWith("Yes")).content).toContain(request.uuid);
        expect(send.mock.calls.map(([reply]) => reply)).toEqual(Array(2).fill({
          destination: { channel, thread },
          text: "A reply here doesn't answer a request. " + link + "Answer on the Pending page> in " + PRODUCT_NAME + ".",
        }));
        expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid: request.uuid } })).toMatchObject({ status: "open" });
      });

      it.each([false, true])("are routed the same when the reply arrives before the message was recorded (recorded during its lookup: %s)", async recorded => {
        await queueNotice(kind);
        const thread = timestamp();
        send.mockImplementationOnce(async () => {
          const [notice] = await notices();
          provider.ownThreadRoute = async root => {
            if (root.thread !== thread) return;
            if (recorded) await recordNotice(prisma, notice, { channel, ts: thread });
            return { sendId: notice.uuid };
          };
          await receive("Yes", { thread });
          return { channel, ts: thread };
        });
        await drain();
        const { content } = await replyWith("Yes");
        expect(mentions(content, receiver())).toBe(true);
        expect(marker(content).approvalEligible).toBe(false);
        expect(texts().at(-1)).toContain("A reply here doesn't answer a request.");
        expect(await notices()).toMatchObject([{ channel, ts: thread, nextAttemptAt: null }]);
        expect(await db.externalAdminThread.count({ where: { companyUuid } })).toBe(0);
      });

      it("do not keep an answer in the thread when the message could not be recognized at first", async () => {
        await queueNotice(kind);
        const thread = timestamp();
        send.mockImplementationOnce(async () => {
          await receive("Yes", { thread });
          await answer();
          // The local clock can run ahead of Slack's.
          await db.externalAdminThread.updateMany({ where: { companyUuid }, data: { lastSentAt: new Date(Date.now() + 60_000) } });
          return { channel, ts: thread };
        });
        await drain();
        expect(marker((await replyWith("Yes")).content).approvalEligible).toBe(false);
        send.mockClear();
        await drainAdminRelays(provider, () => true);
        await answer();
        await drainAdminRelays(provider, () => true);
        const { ts: root } = await db.externalPost.findFirstOrThrow({ where: { companyUuid, ts: { not: thread }, thread: null } });
        expect(destinations()).toEqual([{ channel }, { channel, thread: root }]);
      });

      it("do not attract comments, even if the thread was saved as a comment thread", async () => {
        const { thread } = await sendNotice(kind);
        await db.externalAdminThread.create({ data: {
          provider: "slack", channel, companyUuid, agentUuid: bob.uuid, entityType: "task", entityUuid: taskUuid,
          thread, externalUser: slackUser, lastSentAt: new Date(),
        } });
        await answer();
        await drainAdminRelays(provider, () => true);
        expect(destinations()).toEqual([{ channel }]);
      });

      it("say so when the reply cannot be delivered", async () => {
        const { thread } = await sendNotice(kind);
        vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
        await db.task.delete({ where: { uuid: taskUuid } });
        await receive("Yes", { thread });
        expect(texts()).toEqual([expect.stringMatching(new RegExp(`^:x: Couldn't send that to ${PRODUCT_NAME}\\. A reply here doesn't answer`))]);
      });

      it.each([true, false])("leave approval by comment working (with replyToCommentUuid: %s)", async withHint => {
        const { thread } = await sendNotice(kind);
        await receive("Not sure yet", { thread });
        send.mockClear();
        const comment = await answer(receiver().uuid, withHint ? (await replyWith("Not sure yet")).uuid : undefined);
        if (withHint) expect(comment.replyToCommentUuidUsed).toBe(false);
        await drainAdminRelays(provider, () => true);
        expect(destinations()).toEqual([{ channel }]);

        const { ts: root } = await db.externalPost.findFirstOrThrow({ where: { companyUuid, ts: { not: thread } } });
        await receive("Go ahead", { thread: root });
        const { content } = await replyWith("Go ahead");
        expect(marker(content).approvalEligible).toBe(true);
        expect(mentions(content, receiver())).toBe(true);

        // Another reply under the notice does not pull later comments back into it.
        await receive("One more thing", { thread });
        send.mockClear();
        await answer(receiver().uuid);
        await drainAdminRelays(provider, () => true);
        expect(destinations()).toEqual([{ channel, thread: root }]);
      });
    });
  });
});
