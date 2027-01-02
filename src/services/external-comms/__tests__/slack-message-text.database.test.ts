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
import { drainUserNotices } from "../user-notices";
import { enqueuePendingSummaries } from "../user-notices-enqueue";
import { PRODUCT_NAME } from "@/lib/brand";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const TITLE = "[Bug] Fix `login` for **all** <b> & [docs](https://a.test/x_y) at https://b.test/c?d=1&e=2";
const TITLE_SHOWN = "[Bug] Fix `login` for **all** &lt;b&gt; &amp; [docs](https://a.test/x_y) at https://b.test/c?d=1&amp;e=2";
const NAME = "Bob **B** `x` <y> & z.test";
const NAME_SHOWN = "Bob **B** `x` &lt;y&gt; &amp; z.test";
const ZWSP = "\u200b";
const NAME_UNLINKED = `Bob **B** \`x\` &lt;y&gt; &amp; z.${ZWSP}test`;
const TITLE_UNLINKED = "[Bug] Fix `login` for **all** &lt;b&gt; &amp; "
  + `[docs](https:${ZWSP}//a.${ZWSP}test/x_y) at https:${ZWSP}//b.${ZWSP}test/c?d=1&amp;e=2`;
const ORIGIN = "https://chorus.example.test";
const DEPLOY_NOTE = `Note: to approve a deploy, answer in ${PRODUCT_NAME}. A Slack reply doesn't count.`;

// What Slack's Web API receives, whichever part of Chorus builds it.
describe.skipIf(!databaseUrl)("exact Slack messages", () => {
  let db: PrismaClient;
  let database: ReturnType<typeof startPostgresDatabase> | undefined;
  let companyUuid: string;
  let projectUuid: string;
  let adminUuid: string;
  let agentUuid: string;
  let taskUuid: string;
  let channel: string;
  let provider: SlackProvider;
  let posts: Record<string, unknown>[];
  let nextTs = 0;
  const queue = new InboundQueue("slack");
  const slackUser = "UEXACT";

  const timestamp = () => Math.floor(Date.now() / 1000) + "." + String(++nextTs).padStart(6, "0");
  const taskUrl = () => `${ORIGIN}/projects/${projectUuid}/tasks/${taskUuid}`;
  const identity = () => ({
    username: NAME, icon_url: `${ORIGIN}/api/external-comms/avatar.png?${new URLSearchParams({ seed: NAME })}`,
  });

  // A database of its own: every workspace in a database shares the Slack queues.
  beforeAll(async () => {
    database = startPostgresDatabase(databaseUrl!, "exact_slack_text", `exact-slack-text-${process.pid}`);
    ({ db } = await database);
    state.db = db;
  }, 60_000);

  beforeEach(async () => {
    channel = "D" + randomUUID().replace(/-/g, "");
    posts = [];
    companyUuid = (await db.company.create({ data: { name: "Exact Slack text" } })).uuid;
    adminUuid = (await db.user.create({ data: { companyUuid, oidcSub: "exact", name: "Admin", workspaceAdmin: true } })).uuid;
    await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: adminUuid, externalUser: slackUser } });
    projectUuid = (await db.project.create({ data: { companyUuid, name: "Exact" } })).uuid;
    agentUuid = (await db.agent.create({ data: { companyUuid, name: NAME, ownerUuid: adminUuid } })).uuid;
    taskUuid = (await db.task.create({ data: {
      companyUuid, projectUuid, title: TITLE, assigneeType: "agent", assigneeUuid: agentUuid, createdByUuid: agentUuid,
    } })).uuid;
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + taskUuid);
    vi.stubEnv("NEXTAUTH_URL", ORIGIN);
    vi.stubEnv("PENDING_DIGEST_HOUR", "0");
    const fetch = async (url: string | URL, init?: { body?: unknown }) => {
      const method = new URL(url).pathname.split("/").at(-1)!;
      const params = Object.fromEntries(new URLSearchParams(String(init?.body)));
      const ok = (data: object) => Response.json({ ok: true, ...data });
      switch (method) {
        case "auth.test": return ok({ user_id: "UBOT", team_id: "TTEST", bot_id: "BBOT" });
        case "conversations.open": return ok({ channel: { id: channel } });
        case "conversations.replies": return ok({ messages: [] });
        case "users.info": return ok({ user: { name: "admin" } });
        case "chat.getPermalink": return ok({ permalink: "https://work.slack.com/x" });
        case "chat.postMessage": {
          posts.push({ ...params, ...(params.metadata && { metadata: JSON.parse(params.metadata) }) });
          return ok({ channel: params.channel, ts: timestamp() });
        }
        default: throw new Error("Unexpected Slack method: " + method);
      }
    };
    provider = new SlackProvider({
      appToken: "xapp-test", botToken: "xoxb-test", subscribe: request => queue.subscribe(request), webOptions: { fetch },
    });
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await (await database?.catch(() => undefined))?.stop(); }, 60_000);

  async function mention(text: string) {
    await createComment({
      companyUuid, targetType: "task", targetUuid: taskUuid, authorType: "agent", authorUuid: agentUuid,
      content: `@[Admin](user:${adminUuid}) ${text}`,
    });
    const relay = await db.externalAdminRelay.findFirstOrThrow({ where: { companyUuid }, orderBy: { position: "desc" } });
    await drainAdminRelays(provider, () => true);
    return relay.uuid;
  }

  async function raise(question: string) {
    return (await createRequest({
      companyUuid, actor: { type: "agent", uuid: agentUuid }, targetType: "task", targetUuid: taskUuid, question,
      options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], addressees: [{ type: "user", uuid: adminUuid }],
    })).request;
  }

  async function sendNotice() {
    const notice = await db.externalUserNotice.findFirstOrThrow({ where: { companyUuid, nextAttemptAt: { not: null } } });
    await drainUserNotices(provider, () => true);
    return notice.uuid;
  }

  async function reply(text: string, thread?: string) {
    const ts = timestamp();
    await queue.persist({ channel, thread, ts, originalAt: new Date(), user: slackUser, directMessage: true, text, raw: {} });
    await queue.drain(createInboundRouter(provider, 14 * 86_400_000), [], () => true);
    await queue.flushFeedback(request => provider.send(request), () => true);
    return ts;
  }

  it("a mention and the next one in its thread", async () => {
    const body = "## Look **here**\n**Bold**, `**code**`, [PR](https://c.test/1?a=1&b=2) <!channel> & https://d.test";
    const shown = "@Admin ## Look **here**\n*Bold*, `**code**`, <https://c.test/1?a=1&amp;b=2|PR> &lt;!channel&gt; &amp; https://d.test";
    const first = await mention(body);
    const { ts } = await db.externalPost.findFirstOrThrow({ where: { companyUuid } });
    const second = await mention("**Again**");
    const metadata = (relayUuid: string) => ({
      event_type: "chorus_post", event_payload: { agentUuid, entityType: "task", entityUuid: taskUuid, relayUuid, textLength: expect.any(String) },
    });
    expect(posts).toEqual([
      {
        channel, ...identity(), metadata: metadata(first),
        text: `*${NAME_SHOWN}* on task <${taskUrl()}?tab=activity|${TITLE_SHOWN}>:\n\n${shown.replace("**here**", "*here*")}\n\n`
          + `_Reply in this thread to answer ${NAME_SHOWN}._`,
      },
      { channel, thread_ts: ts, ...identity(), metadata: metadata(second), text: "@Admin *Again*" },
    ]);
  });

  it("a mention without a Chorus URL", async () => {
    vi.stubEnv("NEXTAUTH_URL", undefined);
    await mention("Hi");
    expect(posts).toMatchObject([{
      username: NAME, icon_emoji: ":penguin:",
      text: `*${NAME_SHOWN}* on task ${TITLE_SHOWN}:\n\n@Admin Hi\n\n_Reply in this thread to answer ${NAME_SHOWN}._`,
    }]);
    expect(posts[0]).not.toHaveProperty("icon_url");
  });

  it("a mention on a deployment, and the next one in its thread", async () => {
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    await mention("Go?");
    await mention("Again");
    expect(posts.map(post => post.text)).toEqual([
      `*${NAME_SHOWN}* on task <${taskUrl()}?tab=activity|${TITLE_SHOWN}>:\n\n@Admin Go?\n\n`
        + `${DEPLOY_NOTE}\n\n_Reply in this thread to answer ${NAME_SHOWN}._`,
      "@Admin Again",
    ]);
  });

  it("the first and the second answer in a conversation about a deployment that the admin started", async () => {
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    const thread = await reply("Ready?");
    await mention("Yes");
    await mention("Again");
    expect(posts.map(post => [post.thread_ts, post.text])).toEqual([
      [thread, `@Admin Yes\n\n${DEPLOY_NOTE}`], [thread, "@Admin Again"],
    ]);
  });

  it.each(["done", "closed"])("a mention on a deployment that is %s", async status => {
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true, status } });
    await mention("Live");
    const thread = await reply("Thanks");
    await mention("Again");
    expect(posts.map(post => [post.thread_ts, post.text])).toEqual([
      [undefined, `*${NAME_SHOWN}* on task <${taskUrl()}?tab=activity|${TITLE_SHOWN}>:\n\n@Admin Live\n\n_Reply in this thread to answer ${NAME_SHOWN}._`],
      [thread, "@Admin Again"],
    ]);
  });

  it("an approval request", async () => {
    await raise(TITLE);
    const relayUuid = await sendNotice();
    expect(posts).toEqual([{
      channel, ...identity(), metadata: { event_type: "chorus_notice", event_payload: { relayUuid, textLength: expect.any(String) } },
      text: `*${NAME_UNLINKED}* needs a decision on task <${taskUrl()}|${TITLE_SHOWN}>:\n\n> ${TITLE_UNLINKED}\n\n`
        + `<${ORIGIN}/pending|Answer on the Pending page>`,
    }]);
  });

  it("a daily summary", async () => {
    for (const [question, days] of [[TITLE, 3], ["Merge?", 2]] as const) {
      const { uuid } = await raise(question);
      await db.approvalRequest.update({ where: { uuid }, data: { createdAt: new Date(Date.now() - days * 86_400_000) } });
    }
    await db.externalUserNotice.deleteMany({ where: { companyUuid } });
    await enqueuePendingSummaries(new Date());
    const relayUuid = await sendNotice();
    expect(posts).toEqual([{
      channel, metadata: { event_type: "chorus_notice", event_payload: { relayUuid, textLength: expect.any(String) } },
      text: "*2 approval requests are waiting for your answer*\n"
        + `• ${TITLE_UNLINKED} (${NAME_UNLINKED}, 3 days ago)\n• Merge? (${NAME_UNLINKED}, 2 days ago)\n\n`
        + `<${ORIGIN}/pending|Open the Pending page>`,
    }]);
  });

  it("feedback on a failed reply, in a comment thread and under a notice", async () => {
    await mention("Hello");
    const { ts: thread } = await db.externalPost.findFirstOrThrow({ where: { companyUuid } });
    await raise("Go?");
    await sendNotice();
    const { ts: notice } = await db.externalUserNotice.findFirstOrThrow({ where: { companyUuid } });
    // The workspace stays bound, but neither thread has an item left to deliver to.
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
    await db.task.delete({ where: { uuid: taskUuid } });
    posts = [];
    await reply("Yes", thread);
    await reply("Yes", notice!);
    expect(posts).toEqual([
      { channel, thread_ts: thread, text: `:x: Couldn't send that to ${PRODUCT_NAME}.` },
      {
        channel, thread_ts: notice,
        text: `:x: Couldn't send that to ${PRODUCT_NAME}. A reply here doesn't answer a request. <${ORIGIN}/pending|Answer on the Pending page> in ${PRODUCT_NAME}.`,
      },
    ]);
  });

  it("feedback on a delivered reply under a notice, and none for a deployment", async () => {
    await raise("Go?");
    await sendNotice();
    const { ts: notice } = await db.externalUserNotice.findFirstOrThrow({ where: { companyUuid } });
    await db.task.update({ where: { uuid: taskUuid }, data: { isDeploy: true } });
    posts = [];
    await reply("Yes", notice!);
    await reply("Deploy it");
    expect(posts).toEqual([
      {
        channel, thread_ts: notice,
        text: `A reply here doesn't answer a request. <${ORIGIN}/pending|Answer on the Pending page> in ${PRODUCT_NAME}.`,
      },
    ]);
    const contents = (await db.comment.findMany({ where: { companyUuid, targetUuid: taskUuid } })).map(row => row.content).join("\n");
    expect(contents).toContain("Reply to the Slack message for approval request ");
  });
});
