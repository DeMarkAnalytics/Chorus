import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";
import { createRequest } from "@/services/approval-request.service";
import { createComment } from "@/services/comment.service";
import { startPostgresDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { drainAdminRelays } from "../admin-relay";
import { InboundQueue } from "../inbound";
import { SlackProvider } from "../providers/slack/adapter";
import { createInboundRouter } from "../routing";
import { DAY_MS, DEFAULT_SUBSCRIPTION_WINDOW_MS } from "../settings";
import { drainUserNotices } from "../user-notices";
import { enqueuePendingSummaries } from "../user-notices-enqueue";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
type Post = { ts: string; thread_ts?: string; user: string; text: string; username?: string; metadata?: unknown };
/** Which parts of a split message get the metadata. Slack does not document it. */
type Copied = "all" | "first" | "last";

// Slack splits a text over 4,000 characters, and answers with the ID of the last part and the list of all parts.
describe.skipIf(!databaseUrl)("messages that Slack splits, on PostgreSQL", () => {
  let db: PrismaClient;
  let database: ReturnType<typeof startPostgresDatabase> | undefined;
  let companyUuid: string;
  let adminUuid: string;
  let sender: { uuid: string };
  let fallback: { uuid: string };
  let taskUuid: string;
  let fallbackTaskUuid: string;
  let channel: string;
  let provider: SlackProvider;
  let posts: Post[];
  let copied: Copied;
  let loseResponse: boolean;
  let nextTs = 0;
  const queue = new InboundQueue("slack");
  const slackUser = "USPLIT";
  const longText = "All of this is one comment. ".repeat(350);
  const timestamp = () => Math.floor(Date.now() / 1000) + "." + String(++nextTs).padStart(6, "0");

  beforeAll(async () => {
    database = startPostgresDatabase(databaseUrl!, "slack_split", `slack-split-${process.pid}`);
    ({ db } = await database);
    state.db = db;
  }, 60_000);

  beforeEach(async () => {
    channel = "D" + randomUUID().replace(/-/g, "");
    posts = [];
    copied = "all";
    loseResponse = false;
    companyUuid = (await db.company.create({ data: { name: "Split" } })).uuid;
    adminUuid = (await db.user.create({ data: { companyUuid, oidcSub: "split", name: "Admin", workspaceAdmin: true } })).uuid;
    await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: adminUuid, externalUser: slackUser } });
    const { uuid: projectUuid } = await db.project.create({ data: { companyUuid, name: "Split" } });
    sender = await db.agent.create({ data: { companyUuid, name: "Sender", ownerUuid: adminUuid } });
    fallback = await db.agent.create({ data: { companyUuid, name: "Fallback", ownerUuid: adminUuid } });
    const task = async (agent: { uuid: string }) => (await db.task.create({ data: {
      companyUuid, projectUuid, title: "Split", assigneeType: "agent", assigneeUuid: agent.uuid, createdByUuid: agent.uuid,
    } })).uuid;
    taskUuid = await task(sender);
    fallbackTaskUuid = await task(fallback);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + fallbackTaskUuid);
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    vi.stubEnv("PENDING_DIGEST_HOUR", "0");
    provider = new SlackProvider({
      appToken: "xapp-test", botToken: "xoxb-test", subscribe: request => queue.subscribe(request), webOptions: { fetch: slackApi },
    });
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await (await database?.catch(() => undefined))?.stop(); }, 60_000);

  async function slackApi(url: string | URL, init?: { body?: unknown }) {
    const method = new URL(url).pathname.split("/").at(-1)!;
    const params = new URLSearchParams(String(init?.body));
    const ok = (data: object) => Response.json({ ok: true, ...data });
    const between = ({ ts }: Post) => ts > (params.get("oldest") ?? "") && ts < (params.get("latest") ?? "9");
    switch (method) {
      case "auth.test": return ok({ user_id: "UBOT", team_id: "TTEST", bot_id: "BBOT" });
      case "conversations.open": return ok({ channel: { id: channel } });
      case "users.info": return ok({ user: { name: "admin" } });
      case "chat.getPermalink": return ok({ permalink: "https://work.slack.com/x" });
      case "conversations.history": return ok({ messages: posts.filter(post => !post.thread_ts && between(post)).reverse() });
      case "conversations.replies": {
        const thread = params.get("ts");
        return ok({ messages: posts.filter(post => post.ts === thread || (post.thread_ts === thread && between(post))) });
      }
      case "chat.postMessage": {
        const chunks = params.get("text")!.match(/[\s\S]{1,3900}/g)!;
        const labelled = (index: number) => copied === "all" || index === (copied === "first" ? 0 : chunks.length - 1);
        const parts = chunks.map((text, index): Post => ({
          ts: timestamp(), thread_ts: params.get("thread_ts") ?? undefined, user: "UBOT", text, username: params.get("username") ?? undefined,
          metadata: params.has("metadata") && labelled(index) ? JSON.parse(params.get("metadata")!) : undefined,
        }));
        posts.push(...parts);
        if (loseResponse) return new Response(null, { status: 502 });
        const ids = parts.map(({ ts }) => ts);
        return ok({ channel, ts: ids.at(-1), ...(ids.length > 1 && { split_message_timestamps: ids }) });
      }
      default: throw new Error("Unexpected Slack method: " + method);
    }
  }

  const roots = () => posts.filter(post => !post.thread_ts && post.user === "UBOT").map(({ ts }) => ts);

  async function mention(text: string) {
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: sender.uuid,
      content: `@[Admin](user:${adminUuid}) ${text}`,
    });
    await drainAdminRelays(provider, () => true);
  }

  async function drainInbound() {
    await queue.drain(createInboundRouter(provider, DEFAULT_SUBSCRIPTION_WINDOW_MS), [], () => true);
  }

  async function reply(text: string, thread: string) {
    await queue.persist({ channel, thread, ts: timestamp(), originalAt: new Date(), user: slackUser, directMessage: true, text, raw: {} });
    await drainInbound();
  }

  /** The item, the notified agents and the approval mark of each reply, by its text. */
  async function delivered() {
    const comments = await db.comment.findMany({ where: { companyUuid, content: { contains: "~~~external-comms" } }, orderBy: { id: "asc" } });
    return Promise.all(comments.map(async ({ uuid, targetUuid, content }) => ({
      text: /^> (.*)$/m.exec(content)![1], item: targetUuid,
      agents: (await db.mention.findMany({ where: { sourceUuid: uuid } })).map(({ mentionedUuid }) => mentionedUuid),
      approvalEligible: JSON.parse(/~~~external-comms\n(.*)\n~~~/.exec(content)![1]).approvalEligible as boolean,
      underNotice: content.includes("It does not answer a request."),
    })));
  }

  const toSender = (text: string) => ({ text, item: taskUuid, agents: [sender.uuid], approvalEligible: true, underNotice: false });
  const underNotice = (text: string) => ({ text, item: fallbackTaskUuid, agents: [fallback.uuid], approvalEligible: false, underNotice: true });

  async function queueSummary() {
    for (let index = 0; index < 10; index++) {
      const { request } = await createRequest({
        companyUuid, actor: { type: "agent", uuid: sender.uuid }, targetType: "task", targetUuid: taskUuid, question: `Question ${index}?`,
        options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], addressees: [{ type: "user", uuid: adminUuid }],
      });
      await db.approvalRequest.update({
        where: { uuid: request.uuid }, data: { question: `Question ${index} ${"q".repeat(900)}?`, createdAt: new Date(Date.now() - 2 * DAY_MS) },
      });
    }
    await db.externalUserNotice.deleteMany({ where: { companyUuid } });
    await enqueuePendingSummaries(new Date());
  }

  describe.each<Copied>(["all", "first", "last"])("with the metadata on: %s", scheme => {
    beforeEach(() => { copied = scheme; });

    async function expectConversation() {
      const [first] = roots();
      expect(roots().length).toBeGreaterThan(2);
      expect(await db.externalPost.findMany({ where: { companyUuid }, select: { ts: true } })).toEqual([{ ts: first }]);
      expect(await db.externalAdminThread.findMany({ where: { companyUuid }, select: { thread: true } })).toEqual([{ thread: first }]);
      const followed = (await queue.subscriptions(new Date(0))).filter(subscription => subscription.channel === channel);
      expect(followed.map(({ thread }) => thread).sort()).toEqual(roots());
      await mention("The next answer");
      expect(posts.at(-1)).toMatchObject({ thread_ts: first, text: "@Admin The next answer" });
    }

    it("a comment is one conversation, and a reply under any part reaches its item and agent", async () => {
      await mention(longText);
      await expectConversation();
      const parts = roots();
      for (const [index, thread] of parts.entries()) await reply(`Reply ${index}`, thread);
      expect(await delivered()).toEqual(parts.map((_, index) => toSender(`Reply ${index}`)));
    });

    it("a comment whose send got no answer is found again by its first part", async () => {
      loseResponse = true;
      await mention(longText);
      loseResponse = false;
      expect(await db.externalPost.count({ where: { companyUuid } })).toBe(0);
      const parts = roots();
      await db.externalAdminRelay.updateMany({ where: { companyUuid }, data: { nextAttemptAt: new Date() } });
      await drainAdminRelays(provider, () => true);
      expect(roots()).toEqual(parts);
      await expectConversation();
      await reply("Late part", parts.at(-1)!);
      expect(await delivered()).toEqual([toSender("Late part")]);
    });

    it("replies that were sent while Chorus was offline are read under every part", async () => {
      await mention(longText);
      const parts = roots();
      posts.push(...parts.map((thread, index) => ({ ts: timestamp(), thread_ts: thread, user: slackUser, text: `Reply ${index}` })));
      for (const subscription of await queue.subscriptions(new Date(0))) {
        if (subscription.channel === channel) await queue.backfill(subscription, request => provider.readInbound(request), () => true);
      }
      await drainInbound();
      expect((await delivered()).map(({ text, item, agents }) => ({ text, item, agents })))
        .toEqual(parts.map((_, index) => ({ text: `Reply ${index}`, item: taskUuid, agents: [sender.uuid] })));
    });

    it.each([false, "a new lookup", "the first reply"])("a reply under any part of a notice never counts as an approval (send confirmed by: %s)", async lost => {
      await queueSummary();
      loseResponse = Boolean(lost);
      await drainUserNotices(provider, () => true);
      loseResponse = false;
      if (lost === "the first reply") {
        await reply("Quick", roots().at(-1)!);
        expect(await delivered()).toEqual([underNotice("Quick")]);
        await db.comment.deleteMany({ where: { companyUuid, content: { contains: "Quick" } } });
      } else if (lost) {
        await db.externalUserNotice.updateMany({ where: { companyUuid }, data: { nextAttemptAt: new Date() } });
        await drainUserNotices(provider, () => true);
      }
      const parts = roots();
      expect(parts.length).toBeGreaterThan(2);
      expect(await db.externalUserNotice.findMany({ where: { companyUuid }, select: { ts: true } })).toEqual([{ ts: parts[0] }]);
      const followed = (await queue.subscriptions(new Date(0))).filter(subscription => subscription.channel === channel);
      expect(followed.map(({ thread }) => thread).sort()).toEqual(parts);
      for (const [index, thread] of parts.entries()) await reply(`Yes ${index}`, thread);
      expect(await delivered()).toEqual(parts.map((_, index) => underNotice(`Yes ${index}`)));

      // An agent that joins the thread does not make it an approval thread.
      const thread = parts.at(-1)!;
      await provider.subscribe({ channel, thread, route: { companyUuid, agentUuid: sender.uuid, entityType: "task", entityUuid: taskUuid } });
      await reply("Approved", thread);
      expect((await delivered()).at(-1)).toMatchObject({ text: "Approved", approvalEligible: false, underNotice: true });
    });
  });

  it.each([true, false])("does not guess the item when two messages of the same agent were split at the same time (sends confirmed: %s)", async confirmed => {
    copied = "first";
    loseResponse = !confirmed;
    await mention(longText);
    const other = (await db.task.create({ data: {
      companyUuid, projectUuid: (await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).projectUuid, title: "Other", createdByUuid: sender.uuid,
    } })).uuid;
    await createComment({
      companyUuid, targetType: "task", targetUuid: other, authorType: "agent", authorUuid: sender.uuid, content: `@[Admin](user:${adminUuid}) ${longText}`,
    });
    await drainAdminRelays(provider, () => true);
    const [first, second] = roots();
    await reply("Under the first part", first);
    await reply("Under a later part", second);
    expect(await delivered()).toEqual([
      toSender("Under the first part"),
      confirmed ? toSender("Under a later part")
        : { text: "Under a later part", item: fallbackTaskUuid, agents: [fallback.uuid], approvalEligible: false, underNotice: false },
    ]);
  });
});
