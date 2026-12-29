import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../generated/prisma/client";
import { createMcpServer } from "@/mcp/server";
import { MAX_COLLECTION_JSON_BYTES } from "@/mcp/tools/collection-contract";
import { GET as getAvatar } from "@/app/api/external-comms/avatar.png/route";
import type { AgentAuthContext } from "@/types/auth";
import { externalProviders } from "../index";
import { InboundQueue } from "../inbound";
import { reconcileOutboundReceipts } from "../outbound-receipts";
import { createInboundRouter } from "../routing";
import { slackModule } from "../providers/slack";
import { SlackProvider } from "../providers/slack/adapter";
import { registerProviderModule } from "../registry";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const database = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/prisma", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/prisma")>(),
  get prisma() { return database.client; },
}));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const actionPrefix = "chorus_external_";
const channel = "C0T3TEST";
const dmChannel = "D0T3TEST";
const unrelatedChannel = "C0T3OTHER";
const root = "1765850000.000001";
const reply = "1765850001.000002";
const sentTs = "1765850002.000003";
const slackUserId = "U0TARGET";
const fakeOrigin = "https://chorus.example.test";
const slackPermalink = (ts: string, conversation = channel) => `https://test.slack.com/archives/${conversation}/p${ts.replace(".", "")}`;
const identity = { agentName: "Bender Test", type: "agent", roles: [], permissions: ["task:read"] } as const;

describe("Slack avatar endpoint", () => {
  it("returns a PNG that Slack can load without a Chorus session", async () => {
    const result = getAvatar(new Request(`${fakeOrigin}/api/external-comms/avatar.png?seed=Bender+Test`));
    expect(result.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await result.arrayBuffer());
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });
});

describe("disabled external communications", () => {
  it("returns a disabled error and audits each of the five tool calls", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
    const out = captureAudit();
    const client = await connect({
      ...identity, roles: [], permissions: [], actorUuid: "agent", companyUuid: "company",
    });
    try {
      const { tools } = await client.listTools();
      expect(tools.filter(({ name }) => name.startsWith(actionPrefix) && name !== "chorus_external_health")).toHaveLength(5);
      for (const [action, args] of [
        ["post", { channel, text: "private text" }],
        ["dm", { recipient: { externalUserId: slackUserId }, text: "private text" }],
        ["read_channel", { channel }],
        ["read_thread", { channel, thread: root }],
        ["subscribe_thread", { channel, thread: root, entity: { type: "task", uuid: "853cb585-c09a-4f69-8dff-90cd212ef5dc" } }],
      ] as const) {
        const result = await call(client, action, args);
        expect(result).toMatchObject({ error: true, data: expect.stringMatching(/disabled/) });
      }
      const actions = ["post", "dm", "read_channel", "read_thread", "subscribe_thread"];
      for (const action of actions) {
        expect(await call(client, action, { channel: 42, text: "private text" }))
          .toMatchObject({ error: true, data: expect.stringMatching(/disabled/) });
      }
      expect(out.lines.map(line => line.action)).toEqual([...actions, ...actions]);
      const post = tools.find(tool => tool.name === actionPrefix + "post");
      expect(post?.inputSchema).toMatchObject({ required: ["channel", "text"] });
      expect(post?.inputSchema).toMatchObject({ additionalProperties: false });
      expect(Object.keys(post?.inputSchema.properties ?? {}).sort()).toEqual(["channel", "entity", "provider", "text", "thread"]);
      expect(out.lines.every(line => line.ok === false && line.agentUuid === "agent")).toBe(true);
      expect(JSON.stringify(out.lines)).not.toContain("private text");
      expect(await call(client, "post", { provider: "slack", channel, text: "private text" }))
        .toMatchObject({ error: true, data: "Slack external communications is disabled" });
      expect(out.lines.at(-1)).toMatchObject({ provider: "slack", ok: false });
    } finally {
      await client.close();
      out.restore();
      vi.unstubAllEnvs();
    }
  });
});

// Tests that rename the provider, to keep their rows apart, need its module under that ID too.
const alsoEnabled = new Set<string>();
for (const id of ["slack-receipt-test", "slack-rejected-send-test"]) {
  registerProviderModule({
    ...slackModule, id, commonSettings: values => ({ ...slackModule.commonSettings(values), enabled: alsoEnabled.has(id) }),
  });
}

describe.skipIf(!databaseUrl)("outbound MCP tools with Slack Web API and PostgreSQL", () => {
  let prisma: PrismaClient;
  let auth: AgentAuthContext;
  let client: Client;
  let taskUuid: string;
  let privateTaskUuid: string;
  let userUuid: string;
  let postFailure: string | undefined;
  let postRetryAfter: number | undefined;
  let openFailure: string | undefined;
  let permalinkFailure: boolean;
  let historyText: string;
  let afterPostAccepted: (() => void) | undefined;
  let acceptedMetadata: unknown;
  let receiptLookupFailure: boolean;
  const calls: { method: string; args: URLSearchParams }[] = [];
  const queue = new InboundQueue("slack");
  const reportOutbound = vi.fn(async () => {});
  const request = vi.fn(async (url: string | URL, options?: { body?: unknown }) => {
    const method = String(url).split("/").at(-1)!;
    const args = new URLSearchParams(String(options?.body));
    const ok = (data: Record<string, unknown>) => Response.json({ ok: true, ...data });
    const rootMessage = { user: slackUserId, ts: root, text: historyText, reply_count: 1 };
    calls.push({ method, args });
    switch (method) {
      case "auth.test":
        return ok({ user_id: "UOWNBOT", bot_id: "BOWN", team_id: "TTEST" });
      case "conversations.open":
        if (openFailure) return Response.json({ ok: false, error: openFailure });
        return ok({ channel: { id: dmChannel } });
      case "chat.postMessage":
        if (postRetryAfter) return new Response(null, { status: 429, headers: { "Retry-After": String(postRetryAfter) } });
        if (postFailure) return Response.json({ ok: false, error: postFailure });
        acceptedMetadata = JSON.parse(args.get("metadata")!);
        afterPostAccepted?.();
        return ok({ channel: args.get("channel"), ts: sentTs });
      case "conversations.history":
        return ok({ messages: [rootMessage], response_metadata: { next_cursor: "next-page" } });
      case "conversations.replies":
        if (receiptLookupFailure) return Response.json({ ok: false, error: "internal_error" });
        if (args.has("oldest")) return ok({ messages: [
          { bot_id: "BOTHER", ts: reply, thread_ts: root, text: "untrusted receipt", metadata: acceptedMetadata },
          { bot_id: "BOWN", ts: sentTs, thread_ts: root, text: "accepted", metadata: acceptedMetadata },
        ] });
        return ok({ messages: args.get("limit") === "1" ? [rootMessage] : [
          rootMessage, { bot_id: "BOTHER", username: "A bot", ts: reply, text: "a reply", thread_ts: root },
        ] });
      case "chat.getPermalink":
        return permalinkFailure ? Response.json({ ok: false, error: "message_not_found" })
          : ok({ permalink: slackPermalink(args.get("message_ts")!, args.get("channel")!) });
      default:
        throw new Error(`Unexpected Slack method: ${method}`);
    }
  });

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    database.client = prisma;
    const { uuid: companyUuid } = await prisma.company.create({ data: { name: "Outbound tool test" } });
    const { uuid: actorUuid } = await prisma.agent.create({ data: { name: identity.agentName, companyUuid } });
    auth = { ...identity, companyUuid, actorUuid, roles: [], permissions: [...identity.permissions] };
    const project = await prisma.project.create({ data: { companyUuid, name: "Public" } });
    const privateProject = await prisma.project.create({ data: { companyUuid, name: "Private", visibility: "private" } });
    taskUuid = (await prisma.task.create({
      data: { companyUuid, projectUuid: project.uuid, title: "Slack test", createdByUuid: actorUuid },
    })).uuid;
    privateTaskUuid = (await prisma.task.create({
      data: { companyUuid, projectUuid: privateProject.uuid, title: "Private Slack test", createdByUuid: actorUuid },
    })).uuid;
    userUuid = (await prisma.user.create({ data: { companyUuid, oidcSub: "outbound-test" } })).uuid;
    await prisma.externalUserIdentity.create({
      data: { provider: "slack", companyUuid, userUuid, externalUser: slackUserId },
    });
    externalProviders.register(new SlackProvider({
      appToken: "app-test", botToken: "bot-test", subscribe: item => queue.subscribe(item),
      webOptions: { fetch: request }, onOutbound: reportOutbound,
    }));
    client = await connect(auth);
  });

  beforeEach(() => {
    calls.length = 0;
    postFailure = undefined;
    postRetryAfter = undefined;
    openFailure = undefined;
    reportOutbound.mockClear();
    permalinkFailure = false;
    historyText = "thread root";
    afterPostAccepted = undefined;
    acceptedMetadata = undefined;
    receiptLookupFailure = false;
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("NEXTAUTH_URL", fakeOrigin);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "task:" + taskUuid);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (!auth) return;
    await prisma.externalPost.deleteMany({ where: { agentUuid: auth.actorUuid } });
    await prisma.externalOutboundReceipt.deleteMany({ where: { agentUuid: auth.actorUuid } });
    await prisma.externalThreadSubscription.deleteMany({ where: { agentUuid: auth.actorUuid } });
    const testChannels = { channel: { in: [channel, dmChannel, unrelatedChannel] } };
    await prisma.externalInboundEvent.deleteMany({ where: testChannels });
    await prisma.externalConversation.deleteMany({ where: testChannels });
    await prisma.mention.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.notification.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.comment.deleteMany({ where: { companyUuid: auth.companyUuid } });
  });

  afterAll(async () => {
    await client?.close();
    if (!auth) return;
    await prisma.externalUserIdentity.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.task.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.project.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.agent.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.user.deleteMany({ where: { companyUuid: auth.companyUuid } });
    await prisma.company.delete({ where: { uuid: auth.companyUuid } });
    await prisma.$disconnect();
  });

  it("blocks unowned Slack DM history before it reaches the provider", async () => {
    expect(await call(client, "read_channel", { channel: dmChannel }))
      .toMatchObject({ error: true, data: expect.stringContaining("outside the calling agent's access") });
    expect(calls).toEqual([]);
  });

  it("asks the provider what a direct message is, and refuses the call when the provider cannot tell", async () => {
    const provider = externalProviders.get("slack")!;
    const check = vi.spyOn(provider, "isDirectMessage");
    onTestFinished(() => check.mockRestore());
    check.mockResolvedValueOnce(true);
    expect(await call(client, "read_channel", { channel }))
      .toMatchObject({ error: true, data: "This Slack DM is outside the calling agent's access" });
    check.mockRejectedValueOnce(new Error("Cannot tell whether this is a direct message"));
    expect(await call(client, "post", { channel, text: "hello" }))
      .toMatchObject({ error: true, data: "Cannot tell whether this is a direct message" });
    expect(calls).toEqual([]);
    check.mockResolvedValueOnce(false);
    expect((await call(client, "read_channel", { channel: dmChannel })).error).toBeFalsy();
  });

  it("keeps DM thread access scoped to thread operations", async () => {
    await prisma.externalPost.create({
      data: {
        provider: "slack", channel: dmChannel, ts: root,
        companyUuid: auth.companyUuid, agentUuid: auth.actorUuid,
        entityType: "task", entityUuid: taskUuid,
      },
    });

    const allowed = await call(client, "read_thread", { channel: dmChannel, thread: root });
    expect(allowed.error).toBeFalsy();
    expect(calls.some(({ method }) => method === "conversations.replies")).toBe(true);
    calls.length = 0;

    const denied = await call(client, "read_channel", { channel: dmChannel });
    expect(denied).toMatchObject({
      error: true, data: expect.stringContaining("outside the calling agent's access"),
    });
    expect(await call(client, "read_channel", { channel: dmChannel, thread: root }))
      .toMatchObject({ error: true, data: expect.stringContaining("Unrecognized key") });
    expect(calls).toEqual([]);
  });

  it("does not authorize a non-owner DM read from an outbound reply record", async () => {
    await prisma.externalPost.create({
      data: {
        provider: "slack", channel: dmChannel, ts: reply, thread: root,
        companyUuid: auth.companyUuid, agentUuid: auth.actorUuid,
      },
    });
    expect(await call(client, "read_thread", { channel: dmChannel, thread: reply }))
      .toMatchObject({ error: true, data: expect.stringContaining("outside the calling agent's access") });
    expect(calls).toEqual([]);
  });

  it("allows schedule comment reads through MCP with project admin permission", async () => {
    const task = await prisma.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    const schedule = await prisma.schedule.create({ data: {
      companyUuid: auth.companyUuid, projectUuid: task.projectUuid, name: "Scheduled relay",
      assigneeUuid: auth.actorUuid, createdByType: "agent", createdByUuid: auth.actorUuid,
      cron: "0 1 * * *", timezone: "UTC", template: { title: "Deploy" },
    } });
    const adminClient = await connect({ ...auth, permissions: ["project:admin"] });
    const request = { name: "chorus_get_comments", arguments: { targetType: "schedule", targetUuid: schedule.uuid } };
    try {
      expect((await adminClient.callTool(request)).isError).toBeFalsy();
      expect((await client.callTool(request)).isError).toBe(true);
    } finally {
      await adminClient.close();
      await prisma.schedule.delete({ where: { uuid: schedule.uuid } });
    }
  });

  it("posts with an emoji icon when Chorus has no HTTPS URL", async () => {
    vi.stubEnv("NEXTAUTH_URL", "http://localhost:8637");
    expect(await call(client, "post", { channel, text: "status" })).toMatchObject({ data: { channel, messageId: sentTs } });
    const sent = calls.find(({ method }) => method === "chat.postMessage")!.args;
    expect(sent.get("icon_emoji")).toMatch(/^:[a-z_]+:$/);
    expect(sent.has("icon_url")).toBe(false);
  });

  it("customizes the Slack post, saves its entity and enables replay and routing on the root", async () => {
    const audit = captureAudit();
    try {
      const entity = { type: "task", uuid: taskUuid };
      const result = await call(client, "post", { channel, thread: root, text: "status", entity });
      expect(result).toMatchObject({ data: { channel, messageId: sentTs, permalink: slackPermalink(sentTs) } });
      const sent = calls[0].args;
      expect(calls[0].method).toBe("chat.postMessage");
      expect(sent.get("username")).toBe(auth.agentName);
      expect(sent.get("icon_url")).toBe(`${fakeOrigin}/api/external-comms/avatar.png?seed=Bender+Test`);
      expect(sent.get("thread_ts")).toBe(root);
      expect(JSON.parse(sent.get("metadata")!)).toEqual({
        event_type: "chorus_post",
        event_payload: { agentUuid: auth.actorUuid, entityType: "task", entityUuid: taskUuid, relayUuid: expect.any(String), textLength: "6" },
      });
      expect(await prisma.externalPost.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
        { provider: "slack", channel, ts: sentTs, thread: root, companyUuid: auth.companyUuid, entityUuid: taskUuid },
      ]);
      expect(await prisma.externalThreadSubscription.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
        { channel, thread: root, entityUuid: taskUuid },
      ]);
      expect(await queue.subscriptions(new Date(0))).toContainEqual({ channel, thread: root });
      expect(await prisma.externalOutboundReceipt.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
      expect(audit.lines).toEqual([{
        event: "external_comms_audit", agentUuid: auth.actorUuid, action: "post", provider: "slack",
        channel, ts: sentTs, permalink: slackPermalink(sentTs), entity, time: expect.stringMatching(/Z$/), ok: true,
      }]);
    } finally {
      audit.restore();
    }
  });

  it("keeps a malformed ID out of the audit, because it can be private text", async () => {
    const audit = captureAudit();
    try {
      expect(await call(client, "post", { channel: "private text", thread: root, text: "x" }))
        .toMatchObject({ error: true, data: expect.stringContaining("Invalid channel") });
      expect(audit.lines).toEqual([expect.objectContaining({ provider: "slack", channel: null, ts: root, ok: false })]);
    } finally {
      audit.restore();
    }
  });

  it("recovers a linked Slack receipt when recording the accepted reply failed", async () => {
    const provider = externalProviders.get("slack")!;
    const originalId = provider.id;
    // Other PostgreSQL suites drain their own Slack events in parallel.
    Object.defineProperty(provider, "id", { value: "slack-receipt-test" });
    onTestFinished(() => { Object.defineProperty(provider, "id", { value: originalId }); });
    const queue = new InboundQueue(provider.id);
    const store = vi.spyOn(prisma, "$transaction");
    afterPostAccepted = () => { store.mockRejectedValueOnce(new Error("database went away after Slack accepted")); };
    try {
      const entity = { type: "task", uuid: taskUuid };
      await expect(call(client, "post", { channel, thread: root, entity, text: "status" }))
        .resolves.toMatchObject({ error: true, data: expect.stringContaining("Message already sent") });
      expect(acceptedMetadata).toMatchObject({ event_payload: { relayUuid: expect.any(String) } });
      expect(await prisma.externalPost.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
      expect(await prisma.externalThreadSubscription.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
    } finally {
      store.mockRestore();
    }

    const quietWindow = 14 * 86_400_000;
    const inboundTs = "1765850003.000004";
    const received = {
      ts: inboundTs, originalAt: new Date(), user: slackUserId, text: "Reply while recording was unavailable", directMessage: false, raw: {},
    };
    await queue.persist({ ...received, channel, thread: root });
    await queue.persist({ ...received, channel: unrelatedChannel });
    const status = (messageChannel: string) => prisma.externalInboundEvent.findUniqueOrThrow({
      where: { provider_channel_ts: { provider: provider.id, channel: messageChannel, ts: inboundTs } },
      select: { status: true },
    });
    const handler = createInboundRouter(provider, quietWindow);
    const drain = () => queue.drain(handler, [], () => true, { receiptCompanyUuid: auth.companyUuid });

    receiptLookupFailure = true;
    await prisma.externalOutboundReceipt.updateMany({
      where: { agentUuid: auth.actorUuid }, data: { createdAt: new Date(Date.now() - 60_000) },
    });
    await reconcileOutboundReceipts(provider, quietWindow, () => true);
    await drain();
    expect(await status(channel)).toEqual({ status: "pending" });
    expect(await status(unrelatedChannel)).toEqual({ status: "delivered" });
    expect(await prisma.externalOutboundReceipt.count({ where: { agentUuid: auth.actorUuid } })).toBe(1);
    expect(await prisma.externalThreadSubscription.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);

    receiptLookupFailure = false;
    await prisma.externalOutboundReceipt.updateMany({
      where: { agentUuid: auth.actorUuid }, data: { nextAttemptAt: new Date(0) },
    });
    expect(await reconcileOutboundReceipts(provider, quietWindow, () => true))
      .toEqual({ channel, thread: root, after: sentTs });
    expect(await reconcileOutboundReceipts(provider, quietWindow, () => true)).toBeUndefined();
    const conversation = { provider: provider.id, channel, thread: root };
    expect(await prisma.externalConversation.findUnique({
      where: { provider_channel_thread: conversation }, select: { replayAfterTs: true },
    })).toEqual({ replayAfterTs: sentTs });
    await queue.backfill({ channel, thread: root }, async () => ({ messages: [] }), () => true);
    await drain();
    expect(await status(channel)).toEqual({ status: "delivered" });
    expect(await prisma.comment.findMany({ where: { companyUuid: auth.companyUuid, targetUuid: taskUuid } }))
      .toMatchObject([{ content: expect.stringContaining(received.text) }]);
    expect(await prisma.externalPost.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
      { provider: provider.id, channel, ts: sentTs, thread: root, companyUuid: auth.companyUuid, entityUuid: taskUuid },
    ]);
    expect(await prisma.externalThreadSubscription.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
      { channel, thread: root, entityUuid: taskUuid },
    ]);
    expect(await prisma.externalOutboundReceipt.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
    expect(calls.filter(({ method }) => method === "chat.postMessage")).toHaveLength(1);
  });

  it("releases a linked intent after a settled complete read finds no receipt", async () => {
    postFailure = "internal_error";
    await call(client, "post", { channel, thread: root, entity: { type: "task", uuid: taskUuid }, text: "rejected" });
    const where = { agentUuid: auth.actorUuid };
    const provider = externalProviders.get("slack")!;
    const quietWindow = 14 * 86_400_000;
    expect(await reconcileOutboundReceipts(provider, quietWindow, () => true)).toBeUndefined();
    expect(await prisma.externalOutboundReceipt.count({ where })).toBe(1);

    await prisma.externalOutboundReceipt.updateMany({
      where, data: { createdAt: new Date(Date.now() - 60_000), nextAttemptAt: new Date(0) },
    });
    expect(await reconcileOutboundReceipts(provider, quietWindow, () => true)).toBeUndefined();
    expect(await prisma.externalOutboundReceipt.count({ where })).toBe(0);
    expect(await prisma.externalPost.count({ where })).toBe(0);
    expect(await prisma.externalThreadSubscription.count({ where })).toBe(0);
  });

  it.each([
    "not_in_channel",
    "send_on_behalf_not_allowed",
  ])("continues delivering an existing subscription after Slack rejects another linked post with %s", async (rejection) => {
    const provider = externalProviders.get("slack")!;
    const originalId = provider.id;
    Object.defineProperty(provider, "id", { value: "slack-rejected-send-test" });
    onTestFinished(() => { Object.defineProperty(provider, "id", { value: originalId }); });
    const isolatedQueue = new InboundQueue(provider.id);
    const entity = { type: "task", uuid: taskUuid };
    const quietWindow = 14 * 86_400_000;
    await isolatedQueue.subscribe({ channel, thread: root, route: {
      companyUuid: auth.companyUuid, agentUuid: auth.actorUuid, entityType: entity.type, entityUuid: entity.uuid,
    } });
    await isolatedQueue.persist({
      channel, thread: root, ts: "1765850003.000004", originalAt: new Date(), user: slackUserId,
      text: "A reply for the existing subscriber", directMessage: false, raw: {},
    });

    postFailure = rejection;
    receiptLookupFailure = true;
    expect(await call(client, "post", { channel, thread: root, entity, text: "rejected" }))
      .toMatchObject({ error: true, data: expect.stringContaining(rejection) });
    expect(await reconcileOutboundReceipts(provider, quietWindow, () => true)).toBeUndefined();
    await isolatedQueue.drain(createInboundRouter(provider, quietWindow), [], () => true, { receiptCompanyUuid: auth.companyUuid });

    expect(await prisma.comment.findMany({ where: { companyUuid: auth.companyUuid, targetUuid: taskUuid } }))
      .toMatchObject([{ content: expect.stringContaining("A reply for the existing subscriber") }]);
    expect(await prisma.externalOutboundReceipt.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
  });

  it("discards linked receipts for Slack 429s and locally throttled sends", async () => {
    // The real clock moves beyond this fixture's retry deadline at the end of the test.
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 120_000);
    onTestFinished(() => { now.mockRestore(); });
    postRetryAfter = 60;
    const args = { channel, thread: root, entity: { type: "task", uuid: taskUuid }, text: "throttled" };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await call(client, "post", args)).toMatchObject({ error: true, data: "Slack rate-limited this call" });
      expect(await prisma.externalOutboundReceipt.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
    }
    expect(calls.filter(({ method }) => method === "chat.postMessage")).toHaveLength(1);
  });

  it.each([
    ["post", { channel, text: "status" }, { threadTs: root }],
    ["dm", { text: "status" }, { recipient: { slackUserId } }],
    ["dm", { recipient: { externalUserId: slackUserId }, text: "status" }, { threadTs: root }],
    ["read_channel", { channel }, { threadTs: root }],
    ["read_thread", { channel }, { threadTs: root }],
    ["subscribe_thread", { channel, entity: { type: "task", uuid: "853cb585-c09a-4f69-8dff-90cd212ef5dc" } }, { threadTs: root }],
    ["health", {}, { threadTs: root }],
  ])("refuses an old name in chorus_external_%s and sends nothing", async (action, args, old) => {
    const result = await call(client, action, { ...args, ...old });
    expect(result).toMatchObject({ error: true, data: expect.stringMatching(/Unrecognized key: "threadTs"|Pass one valid externalUserId or chorusUserUuid/) });
    expect(calls).toEqual([]);
  });

  it("names Slack when the thread of a post is gone", async () => {
    postFailure = "thread_not_found";
    expect(await call(client, "post", { channel, thread: root, text: "status" }))
      .toMatchObject({ error: true, data: "This Slack thread is unavailable" });
  });

  // `chorus_slack.py` in symbolik-devai matches "Invalid channel: use ", "thread" and "mention", so a change here needs one there.
  it.each([
    ["post", { channel: "general", text: "status" }, "Invalid channel: use a Slack conversation ID such as C0123ABCD"],
    ["post", { channel, thread: "1765850000", text: "status" }, "Invalid thread: use a Slack message timestamp such as 1765850000.000001"],
    ["dm", { recipient: { externalUserId: "bill" }, text: "status" }, "Invalid externalUserId: use a Slack member ID such as U0123ABCD"],
    ["post", { channel, text: "Hi @[Bill](external:bill)" }, "Invalid mention: use a Slack member ID such as U0123ABCD"],
  ])("names the expected format of a wrong ID in chorus_external_%s: %j", async (action, args, message) => {
    expect(await call(client, action, args)).toMatchObject({ error: true, data: message });
    expect(calls).toEqual([]);
  });

  it("sends Markdown to Slack as its own markup, and leaves the caller's Slack markup as text", async () => {
    const text = "**Done:** see [PR #1](https://github.test/a?b=1&c=2), @[Bill W](external:U0TARGET) & @[Bob](agent:a1) <!channel>";
    expect((await call(client, "post", { channel, text })).error).toBeFalsy();
    expect(calls[0].args.get("text"))
      .toBe("*Done:* see <https://github.test/a?b=1&amp;c=2|PR #1>, <@U0TARGET> &amp; @Bob &lt;!channel&gt;");
  });

  it("refuses text over 4,000 characters before sending", async () => {
    expect(await call(client, "post", { channel, text: "x".repeat(4_001) }))
      .toMatchObject({ error: true, data: expect.stringContaining("4000") });
    expect(calls).toEqual([]);
    expect((await call(client, "post", { channel, text: "x".repeat(4_000) })).error).toBeFalsy();
  });

  it("needs a provider only while more than one is enabled, and lists them", async () => {
    onTestFinished(() => alsoEnabled.clear());
    expect((await call(client, "read_channel", { provider: "slack", channel })).error).toBeFalsy();
    expect(await call(client, "health", { provider: "nope" }))
      .toMatchObject({ error: true, data: expect.stringContaining("Unknown provider. Set provider to one of: slack, ") });
    alsoEnabled.add("slack-receipt-test");
    calls.length = 0;
    const listed = expect.stringContaining("More than one provider is enabled. Set provider to one of: slack, slack-receipt-test");
    for (const [action, args] of [["post", { channel, text: "status" }], ["read_channel", { channel }], ["health", {}]] as const) {
      expect(await call(client, action, args)).toMatchObject({ error: true, data: listed });
    }
    expect(calls).toEqual([]);
    expect((await call(client, "post", { provider: "slack", channel, text: "status" })).error).toBeFalsy();
    expect(await call(client, "health", { provider: "slack" })).toMatchObject({ data: { provider: "slack" } });
  });

  it("audits an invalid call exactly once without contacting Slack", async () => {
    const audit = captureAudit();
    try {
      const result = await call(client, "read_channel", { channel, limit: "invalid" });
      expect(result).toMatchObject({ error: true, data: expect.stringContaining("Invalid arguments") });
      expect(calls).toEqual([]);
      expect(audit.lines).toEqual([expect.objectContaining({
        action: "read_channel", channel, ts: null, permalink: null, entity: null, ok: false,
      })]);
    } finally {
      audit.restore();
    }
  });

  it("preserves Slack's not_in_channel error and skips persistence", async () => {
    postFailure = "not_in_channel";
    const result = await call(client, "post", { channel, text: "status" });
    expect(result).toMatchObject({ error: true, data: expect.stringContaining("not_in_channel") });
    expect(await prisma.externalPost.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
  });

  it("starts replay for a linked top-level post and keeps the receipt if permalink lookup fails", async () => {
    permalinkFailure = true;
    expect(await call(client, "post", { channel, text: "status", entity: { type: "task", uuid: taskUuid } }))
      .toMatchObject({ data: { channel, messageId: sentTs, permalink: null } });
    expect(await queue.subscriptions(new Date(0))).toContainEqual({ channel, thread: sentTs });
    expect(await prisma.externalPost.count({ where: { agentUuid: auth.actorUuid } })).toBe(1);
  });

  it.each(["direct", "mapped"])("opens the bot IM before posting to a %s user", async kind => {
    const recipient = kind === "direct" ? { externalUserId: slackUserId } : { chorusUserUuid: userUuid };
    const result = await call(client, "dm", { recipient, text: "DM text" });
    expect(result).toMatchObject({ data: { channel: dmChannel, messageId: sentTs, permalink: slackPermalink(sentTs, dmChannel) } });
    expect(calls.map(call => call.method)).toEqual(["conversations.open", "chat.postMessage", "chat.getPermalink"]);
    expect(calls[0].args.get("users")).toBe(slackUserId);
    expect(calls[1].args.get("channel")).toBe(dmChannel);
    expect(await prisma.externalPost.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
      { channel: dmChannel, entityUuid: null, entityType: null },
    ]);
  });

  it("reports failed MCP owner DM access checks as outbound failures", async () => {
    const ownerClient = await connect({ ...auth, ownerUuid: userUuid });
    try {
      expect((await call(ownerClient, "read_channel", { channel: dmChannel })).error).toBeFalsy();
      expect(reportOutbound).toHaveBeenLastCalledWith({ at: expect.any(Date), ok: true });
      openFailure = "user_not_found";
      expect(await call(ownerClient, "read_channel", { channel: dmChannel }))
        .toMatchObject({ error: true, data: expect.stringContaining("user_not_found") });
      expect(reportOutbound).toHaveBeenLastCalledWith({ at: expect.any(Date), ok: false });
      expect(calls.filter(({ method }) => method === "conversations.history")).toHaveLength(1);
    } finally {
      await ownerClient.close();
    }
  });

  it("rejects mappings outside the calling company and private entities before contacting Slack", async () => {
    const outsiderClient = await connect({ ...auth, companyUuid: "other-company" });
    try {
      expect(await call(outsiderClient, "dm", { recipient: { chorusUserUuid: userUuid }, text: "DM text" }))
        .toMatchObject({ error: true, data: expect.stringContaining("unavailable in this workspace") });
      expect(await call(client, "post", { channel, text: "status", entity: { type: "task", uuid: privateTaskUuid } }))
        .toMatchObject({ error: true });
      expect(calls).toEqual([]);
    } finally {
      await outsiderClient.close();
    }
  });

  it("returns cursor, timestamps, authors, permalinks and thread relationships", async () => {
    expect(await call(client, "read_channel", { channel, cursor: "prior-page" })).toMatchObject({
      data: { cursor: "next-page", messages: [{
        messageId: root, author: { userId: slackUserId }, thread: null, replyCount: 1, permalink: slackPermalink(root),
      }] },
    });
    expect(calls[0].args.get("cursor")).toBe("prior-page");
    expect(await call(client, "read_thread", { channel, thread: root })).toMatchObject({
      data: { cursor: null, messages: [
        { messageId: root, author: { userId: slackUserId }, thread: null, permalink: slackPermalink(root) },
        { messageId: reply, author: { botId: "BOTHER", displayName: "A bot" }, thread: root, permalink: slackPermalink(reply) },
      ] },
    });
  });

  it("keeps the Slack cursor and permalink when a large page needs a text preview", async () => {
    historyText = "🌐".repeat(20_000);
    const result = await call(client, "read_channel", { channel });
    expect(result).toMatchObject({ data: {
      cursor: "next-page",
      messages: [{ messageId: root, permalink: slackPermalink(root), textTruncated: true }],
    } });
    expect(result.bytes).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
  });

  it("validates the thread before saving an explicit subscription and refreshes it idempotently", async () => {
    const entity = { type: "task", uuid: taskUuid };
    const invalid = await call(client, "subscribe_thread", { channel, thread: reply, entity });
    expect(invalid).toMatchObject({ error: true, data: expect.stringContaining("root was not found") });
    expect(await prisma.externalThreadSubscription.count({ where: { agentUuid: auth.actorUuid } })).toBe(0);
    await call(client, "subscribe_thread", { channel, thread: root, entity });
    const again = await call(client, "subscribe_thread", { channel, thread: root, entity });
    expect(again).toMatchObject({ data: { channel, messageId: root, permalink: slackPermalink(root) } });
    expect(await prisma.externalThreadSubscription.findMany({ where: { agentUuid: auth.actorUuid } })).toMatchObject([
      { channel, thread: root, companyUuid: auth.companyUuid, entityUuid: taskUuid },
    ]);
  });
});

async function connect(auth: AgentAuthContext) {
  const server = createMcpServer(auth);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function call(client: Client, action: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name: actionPrefix + action, arguments: args });
  const [content] = result.content as { type: "text"; text: string }[];
  return {
    error: result.isError,
    data: result.isError ? content.text : JSON.parse(content.text) as object,
    bytes: Buffer.byteLength(content.text),
  };
}

function captureAudit() {
  const lines: Record<string, unknown>[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk, ...args) => {
    if (!String(chunk).includes('"event":"external_comms_audit"')) {
      return Reflect.apply(write, process.stdout, [chunk, ...args]);
    }
    lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}
