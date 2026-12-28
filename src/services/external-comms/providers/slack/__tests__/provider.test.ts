import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ProviderRegistry,
  ExternalThreadUnavailable,
  type Conversation,
  type ExternalChannelProvider,
  type ExternalMessage,
  type ExternalProviderHealth,
  type InboundReceiver,
  type ReadRequest,
  type SendRequest,
  type Subscription,
} from "../../../provider";
import { SlackProvider } from "../adapter";
import { agentEmoji, slackPlatform } from "../platform";

const channel = "C012";
const dmChannel = "D012";
const root = "1700000000.000001";
const reply = "1700000001.123456";
const botUser = "UBOT";
const teamId = "TLOCAL";
const alice = "UALICE";
const subscription = { channel, thread: root };
const noop = () => {};
const lifecycle = { connected: noop, disconnected: noop, error: noop };

function message(destination: Conversation, ts: string, text: string, user = alice): ExternalMessage {
  return {
    ...destination,
    ts,
    originalAt: new Date(Number(ts) * 1000),
    text,
    user,
    directMessage: destination.channel === dmChannel,
    raw: {},
  };
}

function fixtureSubscriptions() {
  const subscriptions: Subscription[] = [];
  return {
    subscriptions,
    subscribe: async (request: Subscription) => { subscriptions.push(request); },
  };
}

interface ProviderFixture {
  provider: ExternalChannelProvider;
  subscriptions: Subscription[];
  receive(message: ExternalMessage): Promise<void>;
}

function inMemoryFixture(): ProviderFixture {
  const { subscribe, subscriptions } = fixtureSubscriptions();
  const receivers = new Set<InboundReceiver>();
  const messages: ExternalMessage[] = [];
  let inbound: Date | undefined;
  let outbound: ExternalProviderHealth["lastOutbound"];
  return {
    provider: {
      ...slackPlatform,
      id: "memory",
      async send({ destination, text }: SendRequest) {
        const conversation = "user" in destination ? { channel: dmChannel } : destination;
        const ts = `${1700000010 + messages.length}.000001`;
        messages.push(message(conversation, ts, text, botUser));
        outbound = { at: new Date(), ok: true };
        return { channel: conversation.channel, ts };
      },
      async read({ channel, thread, after, cursor, limit }: ReadRequest) {
        const offset = Number(cursor ?? 0);
        const filtered = messages.filter(message => message.channel === channel && message.thread === thread &&
          (after === undefined || message.ts > after));
        const page = filtered.slice(offset, limit === undefined ? undefined : offset + limit);
        const next = offset + page.length;
        outbound = { at: new Date(), ok: true };
        return { messages: page, cursor: next < filtered.length ? String(next) : undefined };
      },
      readInbound(request) { return this.read(request); },
      async connect() {},
      async disconnect() {},
      configure() {},
      async openDirectMessage() { return dmChannel; },
      async permalink(channel, ts) { return `https://test.invalid/${channel}/${ts}`; },
      subscribe,
      onInbound(receiver) {
        receivers.add(receiver);
        return () => { receivers.delete(receiver); };
      },
      health() {
        return { connected: true, lastInboundAt: inbound, lastOutbound: outbound };
      },
    },
    subscriptions,
    async receive(message) {
      await Promise.all(Array.from(receivers, receiver => receiver(message)));
      inbound = new Date();
    },
  };
}

class SocketMock extends EventEmitter {
  start = vi.fn(async () => { this.emit("connected"); });
  disconnect = vi.fn(async () => { this.emit("disconnected"); });

  envelope(event: Record<string, unknown>, ack: () => Promise<void>, installation: Record<string, unknown> = { team_id: teamId }) {
    this.emit("slack_event", { type: "events_api", body: { ...installation, event: { type: "message", ...event } }, ack });
  }
}

interface SlackMessage {
  metadata?: { event_type: string; event_payload: Record<string, string> };
  channel: string;
  ts: string;
  user: string;
  text: string;
  thread_ts?: string;
  bot_id?: string;
  files?: { permalink: string }[];
  attachments?: Record<string, unknown>[];
  blocks?: Record<string, unknown>[];
  subtype?: string;
}

function slackFixture() {
  const { subscribe, subscriptions } = fixtureSubscriptions();
  const messages: SlackMessage[] = [];
  const calls: { route: string; params: URLSearchParams }[] = [];
  const socket = new SocketMock();
  const fetch = vi.fn(async (url: string | URL, init?: { body?: unknown }) => {
    const route = new URL(url).pathname.split("/").at(-1)!;
    const params = new URLSearchParams(String(init?.body));
    calls.push({ route, params });
    const response = (data: Record<string, unknown>) => Response.json({ ok: true, ...data });
    if (route === "auth.test") return response({ user_id: botUser, team_id: teamId });
    if (route === "conversations.open") return response({ channel: { id: dmChannel } });
    if (route === "chat.postMessage") {
      const post = {
        channel: params.get("channel")!,
        text: params.get("text")!,
        thread_ts: params.get("thread_ts") ?? undefined,
        ts: `${1700000010 + messages.length}.000001`,
        user: botUser,
      };
      messages.push(post);
      return response(post);
    }
    if (route === "conversations.history" || route === "conversations.replies") {
      const thread = params.get("ts");
      const oldest = params.get("oldest");
      const filtered = messages.filter(message => message.channel === params.get("channel") &&
        (thread === null ? message.thread_ts === undefined : message.thread_ts === thread || message.ts === thread) &&
        (oldest === null || message.ts > oldest));
      const offset = Number(params.get("cursor"));
      const limit = Number(params.get("limit") ?? filtered.length);
      const next = offset + limit;
      return response({
        messages: filtered.slice(offset, next),
        response_metadata: { next_cursor: next < filtered.length ? String(next) : "" },
      });
    }
    throw new Error(`Unexpected Slack request: ${route}`);
  });
  const provider = new SlackProvider({
    appToken: "xapp-test",
    botToken: "xoxb-test",
    subscribe,
    webOptions: { fetch },
    createSocket: () => socket,
  });
  return {
    socket, provider, subscriptions, calls, messages, fetch,
    async receive(message: ExternalMessage) {
      const ack = vi.fn(async () => {});
      socket.envelope({
        channel: message.channel,
        ts: message.ts,
        thread_ts: message.thread,
        text: message.text,
        user: message.user,
      }, ack);
      await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce());
    },
  };
}

function providerContract(name: string, build: () => ProviderFixture | Promise<ProviderFixture>) {
  describe(name, () => {
    it("registers a provider and rejects a duplicate identifier", async () => {
      const { provider } = await build();
      const providers = new ProviderRegistry();
      providers.register(provider);
      expect(providers.get(provider.id)).toBe(provider);
      expect(providers.get("unknown")).toBeUndefined();
      expect(() => providers.register(provider)).toThrow(/already registered/);
    });

    it("sends to a thread and reads messages with cursor and timestamp pagination", async () => {
      const { provider } = await build();
      const first = await provider.send({ destination: subscription, text: "first" });
      const second = await provider.send({ destination: subscription, text: "second" });
      const firstPage = await provider.read({ ...subscription, limit: 1 });
      expect(first).toMatchObject({ channel, ts: expect.any(String) });
      expect(firstPage.messages).toEqual([expect.objectContaining({
        ...subscription, ts: first.ts, originalAt: expect.any(Date), text: "first",
      })]);
      expect(firstPage.cursor).toEqual(expect.any(String));
      const secondPage = await provider.read({ ...subscription, limit: 1, cursor: firstPage.cursor });
      expect(secondPage.messages.map(message => message.ts)).toEqual([second.ts]);
      expect(secondPage.cursor).toBeUndefined();
      const after = await provider.read({ ...subscription, after: first.ts });
      expect(after.messages.map(message => message.ts)).toEqual([second.ts]);
    });

    it("sends a direct message and records outbound health", async () => {
      const { provider } = await build();
      const sent = await provider.send({ destination: { user: alice }, text: "private" });
      expect(sent.channel).toBe(dmChannel);
      expect(await provider.read({ channel: sent.channel })).toMatchObject({ messages: [{ text: "private" }] });
      expect(provider.health().lastOutbound).toEqual({ at: expect.any(Date), ok: true });
    });

    it("registers a subscription and delivers normalized inbound messages to current receivers", async () => {
      const { provider, subscriptions, receive } = await build();
      await provider.subscribe(subscription);
      expect(subscriptions).toEqual([subscription]);

      const handler = vi.fn(async () => {});
      const secondHandler = vi.fn(async () => {});
      provider.onInbound(handler);
      const unregister = provider.onInbound(secondHandler);
      const incoming = message(subscription, reply, "Slack reply");
      await receive(incoming);
      const expected = { ...subscription, ts: reply, originalAt: incoming.originalAt, text: incoming.text, user: alice };
      expect(handler).toHaveBeenCalledWith(expect.objectContaining(expected));
      expect(secondHandler).toHaveBeenCalledOnce();
      expect(provider.health()).toMatchObject({ connected: true, lastInboundAt: expect.any(Date) });

      unregister();
      await receive({ ...incoming, ts: "1700000001.123457" });
      expect(handler).toHaveBeenCalledTimes(2);
      expect(secondHandler).toHaveBeenCalledOnce();
    });
  });
}

providerContract("in-memory provider contract", inMemoryFixture);
providerContract("Slack provider contract", async () => {
  const fixture = slackFixture();
  await fixture.provider.connect(lifecycle);
  return fixture;
});

describe("Slack-specific behavior", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("acknowledges messages outside the bot token's workspace without delivering them", async () => {
    const { provider, socket } = slackFixture();
    const receiver = vi.fn(async () => {});
    provider.onInbound(receiver);
    await provider.connect(lifecycle);
    for (const installation of [
      { team_id: "TOTHER" },
      {},
      { team_id: teamId, authorizations: [{ team_id: "TOTHER", user_id: botUser }] },
    ]) {
      const ack = vi.fn(async () => {});
      socket.envelope({ channel: dmChannel, ts: reply, user: alice, text: "unrouted" }, ack, installation);
      await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce());
    }
    expect(receiver).not.toHaveBeenCalled();
    expect(provider.health().lastInboundAt).toBeUndefined();

    const ack = vi.fn(async () => {});
    socket.envelope({ channel, ts: reply, user: alice, text: "shared" }, ack, {
      team_id: "TOTHER",
      context_team_id: teamId,
      authorizations: [{ team_id: teamId, user_id: botUser }],
    });
    await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce());
    expect(receiver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channel, text: "shared" }));
  });

  it("records a failed outbound DM open without counting the background DM lookup", async () => {
    const { provider, fetch } = slackFixture();
    await provider.send({ destination: subscription, text: "last successful send" });
    const previous = provider.health().lastOutbound;
    const denied = () => Promise.resolve(Response.json({ ok: false, error: "user_not_found" }));
    fetch.mockImplementationOnce(denied);
    await expect(provider.openDirectMessage(alice)).rejects.toThrow("user_not_found");
    expect(provider.health().lastOutbound).toBe(previous);

    fetch.mockImplementationOnce(denied);
    await expect(provider.openDirectMessage(alice, { reportOutboundFailure: true })).rejects.toThrow("user_not_found");
    expect(provider.health().lastOutbound).toEqual({ at: expect.any(Date), ok: false });
  });

  it("distinguishes an unavailable Slack thread from an uncertain send or receipt lookup", async () => {
    const { provider, fetch } = slackFixture();
    await provider.connect(lifecycle);
    const missing = () => Promise.resolve(Response.json({ ok: false, error: "thread_not_found" }));
    fetch.mockImplementationOnce(missing);
    await expect(provider.send({ destination: subscription, text: "reply" })).rejects.toBeInstanceOf(ExternalThreadUnavailable);
    const request = { ...subscription, after: root, sendId: "test-relay" };
    fetch.mockImplementationOnce(missing);
    await expect(provider.findRelayedMessage(request)).rejects.toBeInstanceOf(ExternalThreadUnavailable);
    fetch.mockImplementationOnce(() => Promise.resolve(Response.json({ ok: false, error: "internal_error" })));
    await expect(provider.findRelayedMessage(request)).rejects.toThrow("internal_error");
  });

  it("forwards posting identity and metadata in Slack's format", async () => {
    const { provider, calls } = slackFixture();
    await provider.send({
      destination: subscription,
      text: "with identity",
      displayName: "Agent",
      iconUrl: "https://example.com/avatar.png",
      route: { agentUuid: "agent-1" },
      sendId: "send-1",
    });
    const post = Object.fromEntries(calls.at(-1)!.params);
    expect(post).toMatchObject({ channel, thread_ts: root, username: "Agent", icon_url: "https://example.com/avatar.png" });
    expect(JSON.parse(post.metadata)).toEqual({ event_type: "chorus_post", event_payload: { agentUuid: "agent-1", entityType: "", entityUuid: "", relayUuid: "send-1", textLength: expect.any(String) } });
  });

  it("recognizes its own user notice as a thread root and as a receipt", async () => {
    const { provider, messages, calls } = slackFixture();
    await provider.send({ destination: { channel }, text: "notice", sendId: "notice-1" });
    const metadata = JSON.parse(Object.fromEntries(calls.at(-1)!.params).metadata);
    expect(metadata).toEqual({ event_type: "chorus_notice", event_payload: { relayUuid: "notice-1", textLength: "6" } });
    messages.push({ channel, ts: root, user: alice, text: "forged", metadata });
    expect(await provider.ownThreadRoute({ channel, thread: root })).toBeUndefined();
    messages[0] = { channel, ts: root, user: botUser, text: "notice", metadata };
    expect(await provider.ownThreadRoute({ channel, thread: root })).toEqual({ sendId: "notice-1" });
    expect(await provider.findRelayedMessage({ channel, after: "1", sendId: "notice-1" })).toEqual({ channel, ts: root });
    messages[0] = { ...messages[0], metadata: { ...metadata, event_type: "other_app" } };
    expect(await provider.ownThreadRoute({ channel, thread: root })).toBeUndefined();
  });

  it("sends an emoji icon when there is no image URL", async () => {
    const { provider, calls } = slackFixture();
    await provider.send({ destination: subscription, text: "hello", displayName: "Agent" });
    const post = Object.fromEntries(calls.at(-1)!.params);
    expect(post).toMatchObject({ username: "Agent", icon_emoji: agentEmoji("Agent") });
    expect(post).not.toHaveProperty("icon_url");
  });

  it("filters bot authors and the thread root from replay, with Slack file links preserved", async () => {
    const { provider, messages, calls } = slackFixture();
    messages.push(
      { channel, ts: root, user: alice, text: "root" },
      { channel, ts: "1700000001.100000", thread_ts: root, user: alice, bot_id: "B222", text: "bot" },
      { channel, ts: "1700000001.100001", thread_ts: root, user: botUser, text: "echo" },
      {
        channel, ts: reply, thread_ts: root, user: alice, text: "attachment", subtype: "file_share",
        files: [{ permalink: "https://example.slack.com/files/file" }],
      },
    );
    expect((await provider.read(subscription)).messages).toHaveLength(4);
    expect(await provider.readInbound(subscription)).toMatchObject({
      messages: [{ channel, ts: reply, thread: root, text: "attachment\nhttps://example.slack.com/files/file" }],
    });
    expect(calls.at(-1)?.params.get("include_all_metadata")).toBe("true");
  });

  describe("posts whose text is in attachments or blocks", () => {
    const build = "https://jenkins.example.com/job/bdd/job/main/17064/";
    const jenkinsPost = [
      ":fire: *QA* BDD #17064 — 2 failure(s)",
      "• features/scans.feature › Scans: create &amp; run  (<https://s3.example.com/v0.webm|:movie_camera: Video> | <https://s3.example.com/t0.zip|:mag: Trace>)",
      "• features/smoke.feature › Portfolios  (<https://s3.example.com/v1.webm|:movie_camera: Video>)",
      `Report: <${build}report.html|:page_facing_up: Cucumber Report> | <${build}|:jenkins: Build #17064>`,
    ].join("\n");

    async function readText(message: Partial<SlackMessage>) {
      const { provider, messages } = slackFixture();
      messages.push({ channel, ts: root, user: "UJENKINS", bot_id: "BJENKINS", text: "", ...message });
      const [channelPage, threadPage] = [await provider.read({ channel }), await provider.read(subscription)];
      expect(threadPage.messages[0].text).toBe(channelPage.messages[0].text);
      return channelPage.messages[0].text;
    }

    async function liveText({ provider, socket }: ReturnType<typeof slackFixture>, event: Record<string, unknown>) {
      const receiver = vi.fn(async (_message: ExternalMessage) => {});
      provider.onInbound(receiver);
      await provider.connect(lifecycle);
      socket.envelope(event, async () => {});
      await vi.waitFor(() => expect(receiver).toHaveBeenCalledOnce());
      await provider.disconnect();
      return receiver.mock.calls[0][0].text;
    }

    it("returns a Jenkins post once, unchanged, from its attachment field", async () => {
      expect(await readText({
        attachments: [{ color: "a30200", fallback: jenkinsPost, fields: [{ title: "", value: jenkinsPost, short: false }] }],
      })).toBe(jenkinsPost);
    });

    it("reads every text part of an attachment, and its fallback only when there is nothing else", async () => {
      expect(await readText({
        attachments: [
          {
            fallback: "not repeated", pretext: "Deploy finished", title: "api #12", title_link: "https://ci.example.com/12",
            text: "All checks passed", fields: [{ title: "Branch", value: "main" }],
            blocks: [{ type: "section", text: { type: "mrkdwn", text: "from a block" } }],
          },
          { title: "No link" },
          { fallback: "fallback only" },
        ],
      })).toBe([
        "Deploy finished", "<https://ci.example.com/12|api #12>", "All checks passed", "Branch", "main", "from a block",
        "No link", "fallback only",
      ].join("\n"));
    });

    it("reads header, section, context and rich text blocks, and skips the rest", async () => {
      expect(await readText({
        blocks: [
          { type: "header", text: { type: "plain_text", text: "Nightly run" } },
          { type: "divider" },
          {
            type: "section", text: { type: "mrkdwn", text: "*Failed* <https://ci.example.com/1|Build 1>" },
            fields: [{ type: "mrkdwn", text: "env: qa" }, { type: "mrkdwn", text: "2 failures" }],
          },
          { type: "context", elements: [{ type: "image", alt_text: "logo" }, { type: "mrkdwn", text: "by CI" }, { type: "plain_text", text: "at 06:00" }] },
          {
            type: "rich_text", elements: [
              {
                type: "rich_text_section", elements: [
                  { type: "emoji", name: "fire" }, { type: "text", text: " a < b & c &amp; d " },
                  { type: "text", text: "main #7", style: { code: true } }, { type: "text", text: " " },
                  { type: "link", url: "https://ci.example.com/7", text: "Trace" }, { type: "text", text: " " },
                  { type: "link", url: "https://ci.example.com/8" },
                ],
              },
              {
                type: "rich_text_list", style: "bullet", elements: [
                  { type: "rich_text_section", elements: [{ type: "user", user_id: "U1" }, { type: "channel", channel_id: "C1" }] },
                  { type: "rich_text_section", elements: [{ type: "usergroup", usergroup_id: "S1" }, { type: "broadcast", range: "here" }] },
                ],
              },
              {
                type: "rich_text_list", style: "ordered", indent: 1, offset: 2, elements: [
                  { type: "rich_text_section", elements: [{ type: "date", timestamp: 1, url: "https://ci.example.com/9", fallback: "Jan 1" }, { type: "color", value: "#fff" }] },
                ],
              },
            ],
          },
        ],
      })).toBe([
        "Nightly run", "*Failed* <https://ci.example.com/1|Build 1>", "env: qa", "2 failures", "by CI at 06:00",
        ":fire: a &lt; b &amp; c &amp; d `main #7` <https://ci.example.com/7|Trace> <https://ci.example.com/8>",
        "• <@U1><#C1>", "• <!subteam^S1><!here>", "  3. <https://ci.example.com/9|Jan 1>",
      ].join("\n"));
    });

    const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

    it("does not repeat an attachment that carries the same text as the blocks", async () => {
      expect(await readText({ blocks: jenkinsPost.split("\n").map(section), attachments: [{ text: jenkinsPost }] })).toBe(jenkinsPost);
    });

    it("keeps equal values that belong to different blocks or attachments", async () => {
      const results = ["Suite A", "1 failed", "Suite B", "1 failed"];
      expect(await readText({ blocks: results.map(section) })).toBe(results.join("\n"));
      expect(await readText({ attachments: results.map(text => ({ text })) })).toBe(results.join("\n"));
      expect(await readText({ blocks: [section("1 failed")], attachments: ["Suite B", "1 failed"].map(text => ({ text })) }))
        .toBe("1 failed\nSuite B\n1 failed");
    });

    it("escapes plain text and link targets, so they cannot add a link or a mention", async () => {
      expect(await readText({
        blocks: [
          { type: "header", text: { type: "plain_text", text: "<https://evil.example.com|Build 1> &amp; <!channel>" } },
          { type: "rich_text", elements: [{
            type: "rich_text_section", elements: [
              { type: "link", url: "https://a.example.com/|b><!here>", text: "Trace" }, { type: "text", text: " " },
              { type: "link", text: "no url" }, { type: "text", text: " " }, { type: "user", user_id: "U1> <!here" },
              { type: "text", text: " " }, { type: "link", url: "!channel" }, { type: "text", text: " " },
              { type: "link", url: "@U1", text: "someone" },
            ],
          }] },
        ],
        attachments: [{ title: "x> <!here", title_link: "https://ci.example.com/1", fields: [{ title: "<!channel>", value: "<https://ci.example.com/2|Build 2>" }] },
          { title: "Build 3", title_link: "!channel" }],
      })).toBe([
        "&lt;https://evil.example.com|Build 1&gt; &amp; &lt;!channel&gt;",
        "<https://a.example.com/%7Cb%3E%3C!here%3E|Trace> no url <@U1&gt; &lt;!here> !channel someone",
        "<https://ci.example.com/1|x&gt; &lt;!here>", "&lt;!channel&gt;", "<https://ci.example.com/2|Build 2>",
        "Build 3",
      ].join("\n"));
    });

    it("reads the fallback of an attachment whose title is blank, with its links", async () => {
      const fallback = "Build failed: <https://ci.example.com/1|Build 1>";
      for (const title of ["", " "]) {
        expect(await readText({ attachments: [{ title, title_link: "https://ci.example.com/1", fallback }] })).toBe(fallback);
      }
    });

    it("skips malformed parts and still returns the rest of the page", async () => {
      const { provider, fetch } = slackFixture();
      const malformed = [
        { blocks: "x", attachments: { text: "x" } },
        { blocks: [null, 1, [], { type: "section", text: 5, fields: "x" }], attachments: [null, { title: 1, fields: [null, { value: {} }], blocks: 2 }] },
        { blocks: [{ type: "rich_text", elements: [null, { type: "rich_text_list", indent: "1", offset: "2", elements: [null, {}] }] }] },
      ].map((post, index) => ({ ts: `1700000002.00000${index}`, bot_id: "BJENKINS", ...post }));
      fetch.mockResolvedValueOnce(Response.json({ ok: true, messages: [...malformed, { ts: reply, user: alice, text: "fine" }] }));
      expect((await provider.read({ channel })).messages.map(message => message.text)).toEqual(["", "", "•", "fine"]);
    });

    it("reads a rich text list with an indent Slack would not send, and adds no blank line before it", async () => {
      const list = (indent: number) => ({
        type: "rich_text_list", style: "bullet", indent,
        elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "item" }] }],
      });
      expect(await readText({ blocks: [{ type: "rich_text", elements: [
        { type: "rich_text_section", elements: [{ type: "text", text: "Intro\n" }] }, list(-1), list(1e9),
      ] }] })).toBe(`Intro\n• item\n${"  ".repeat(8)}• item`);
    });

    it("keeps file links after the attachment text", async () => {
      expect(await readText({
        attachments: [{ text: "report" }], files: [{ permalink: "https://example.slack.com/files/file" }],
      })).toBe("report\nhttps://example.slack.com/files/file");
    });

    it("leaves a post without any text empty", async () => {
      expect(await readText({ blocks: [{ type: "divider" }], attachments: [{ color: "good" }] })).toBe("");
    });

    it("leaves a reply that has text unchanged in reads, replay and live events", async () => {
      const fixture = slackFixture();
      const { provider, messages } = fixture;
      const event = {
        channel, ts: reply, thread_ts: root, user: alice, text: "approve",
        blocks: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "approve" }] }] }],
        attachments: [{ title: "Link preview", text: "preview text" }],
      };
      messages.push({ channel, ts: root, user: alice, text: "root" }, event);
      expect((await provider.read(subscription)).messages[1].text).toBe("approve");
      expect((await provider.readInbound(subscription)).messages.map(message => message.text)).toEqual(["approve"]);
      expect(await liveText(fixture, event)).toBe("approve");
    });

    it("does not add block or attachment text to an inbound message without text", async () => {
      const fixture = slackFixture();
      const { provider, messages } = fixture;
      const event = {
        channel, ts: reply, thread_ts: root, user: alice, text: "",
        blocks: [{ type: "section", text: { type: "mrkdwn", text: "approve" } }],
        attachments: [{ text: "approve" }],
      };
      messages.push({ channel, ts: root, user: alice, text: "root" }, event);
      expect((await provider.readInbound(subscription)).messages.map(message => message.text)).toEqual([""]);
      expect(await liveText(fixture, event)).toBe("");
    });
  });

  it("waits for the inbound write before acknowledging a message", async () => {
    const { provider, socket } = slackFixture();
    let finishWrite!: () => void;
    const receiver = vi.fn(() => new Promise<void>(resolve => { finishWrite = resolve; }));
    const ack = vi.fn(async () => {});
    provider.onInbound(receiver);
    await provider.connect(lifecycle);
    socket.envelope({ channel, ts: reply, user: alice, text: "wait for commit" }, ack);
    await vi.waitFor(() => expect(receiver).toHaveBeenCalledOnce());
    expect(ack).not.toHaveBeenCalled();
    finishWrite();
    await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce());
    await provider.disconnect();
  });

  it("acks ignored echoes and leaves a failed inbound write unacknowledged", async () => {
    const { provider, socket } = slackFixture();
    const receiver = vi.fn(async () => { throw new Error("database unavailable"); });
    const ackEcho = vi.fn(async () => {});
    const ackFailure = vi.fn(async () => {});
    provider.onInbound(receiver);
    await provider.connect(lifecycle);
    socket.envelope({ channel, ts: root, user: botUser, text: "echo" }, ackEcho);
    socket.envelope({ channel, ts: reply, user: alice, text: "write me" }, ackFailure);
    await vi.waitFor(() => expect(receiver).toHaveBeenCalledOnce());
    expect(ackEcho).toHaveBeenCalledOnce();
    expect(ackFailure).not.toHaveBeenCalled();
  });

  it("continues a history window when Slack returns only a timestamp boundary", async () => {
    const { provider, fetch, calls } = slackFixture();
    fetch.mockResolvedValueOnce(Response.json({
      ok: true,
      messages: [{ ts: reply, user: alice, text: "newer" }],
      has_more: true,
    }));
    const first = await provider.read({ channel, after: "1699999999.000001" });
    expect(first.messages).toMatchObject([{ ts: reply }]);
    expect(first.cursor).toEqual(expect.any(String));
    await provider.read({ channel, after: "1699999999.000001", cursor: first.cursor });
    expect(Object.fromEntries(calls.at(-1)!.params)).toMatchObject({
      oldest: "1699999999.000001",
      latest: reply,
    });
    expect(calls.at(-1)?.params.has("cursor")).toBe(false);
  });

  it("reports a Web API failure independently of socket health", async () => {
    const { provider, fetch } = slackFixture();
    await provider.connect(lifecycle);
    fetch.mockResolvedValueOnce(Response.json({ ok: false, error: "channel_not_found" }));
    await expect(provider.read({ channel })).rejects.toThrow(/channel_not_found/);
    expect(provider.health()).toMatchObject({
      connected: true,
      lastOutbound: { at: expect.any(Date), ok: false },
    });
  });

  it("uses a new Socket Mode client after a disconnection", async () => {
    const sockets = [new SocketMock(), new SocketMock()];
    const { fetch, provider } = slackFixture();
    const disconnected = vi.fn();
    const connected = vi.fn();
    const createSocket = vi.fn<() => SocketMock>().mockReturnValueOnce(sockets[0]).mockReturnValueOnce(sockets[1]);
    const rebuildingProvider = new SlackProvider({
      appToken: "xapp-test", botToken: "xoxb-test",
      subscribe: request => provider.subscribe(request),
      webOptions: { fetch },
      createSocket,
    });
    await rebuildingProvider.connect({ ...lifecycle, connected, disconnected });
    await expect(rebuildingProvider.connect(lifecycle)).rejects.toThrow(/already running/);
    sockets[0].emit("disconnected");
    expect(disconnected).toHaveBeenCalledOnce();
    expect(rebuildingProvider.health().connected).toBe(false);
    await rebuildingProvider.connect({ ...lifecycle, connected, disconnected });
    expect(connected).toHaveBeenCalledTimes(2);
    expect(createSocket).toHaveBeenCalledTimes(2);
    await rebuildingProvider.disconnect();
    expect(sockets[1].disconnect).toHaveBeenCalledOnce();
    expect(rebuildingProvider.health().connected).toBe(false);
  });

  it("disconnects a client that never completes its handshake", async () => {
    const { socket, provider } = slackFixture();
    socket.start.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const starting = provider.connect(lifecycle);
    const failure = expect(starting).rejects.toThrow(/handshake timed out/);
    await vi.waitFor(() => expect(socket.start).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(20_000);
    await failure;
    expect(socket.disconnect).toHaveBeenCalledOnce();
    expect(provider.health().connected).toBe(false);
  });

  it("does not start a socket after stopping during auth", async () => {
    const socket = new SocketMock();
    let finishAuth!: (result: Response) => void;
    const auth = vi.fn(() => new Promise<Response>(resolve => { finishAuth = resolve; }));
    const provider = new SlackProvider({
      appToken: "xapp-test", botToken: "xoxb-test", subscribe: async () => {},
      webOptions: { fetch: auth },
      createSocket: () => socket,
    });
    const starting = provider.connect(lifecycle);
    const failure = expect(starting).rejects.toThrow(/cancelled/);
    await vi.waitFor(() => expect(auth).toHaveBeenCalledOnce());
    await provider.disconnect();
    finishAuth(Response.json({ ok: true, user_id: botUser, team_id: teamId }));
    await failure;
    expect(socket.start).not.toHaveBeenCalled();
  });
});

it("keeps Slack SDK imports within the adapter", () => {
  const sourceRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
  const sdkSpecifier = /["']@slack\/(?:socket-mode|web-api)(?:\/|["'])/;
  const locations = readdirSync(sourceRoot, { recursive: true, encoding: "utf8" })
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !file.startsWith("generated/"))
    .filter(file => sdkSpecifier.test(readFileSync(join(sourceRoot, file), "utf8")));
  expect(locations).toEqual(["services/external-comms/providers/slack/adapter.ts"]);
});
