import { describe, expect, it } from "vitest";
import { SlackProvider } from "../adapter";
import { messageMetadata } from "../split";

const channel = "D012";
const botUser = "UBOT";
const route = { agentUuid: "agent-1", entityType: "task", entityUuid: "task-1" };
const longText = "word ".repeat(1_700);

type Post = Record<string, unknown> & { ts: string };
/** Which parts of a split message get the metadata. Slack does not document it. */
type Copied = "all" | "first" | "last";

const at = (seconds: number) => (1_700_000_000 + seconds).toFixed(6);

/** The parts of one long message, sent `seconds` after the start, a tenth of a second apart. */
function split(seconds: number, copied: Copied, { sendId, username = "Agent", about = route, parts = 3 }: {
  sendId?: string; username?: string; about?: typeof route | null; parts?: number;
} = {}): Post[] {
  const metadata = messageMetadata(longText, sendId, about ?? undefined);
  return Array.from({ length: parts }, (_, index) => ({
    ts: at(seconds + index / 10), user: botUser, username, text: "x".repeat(index === parts - 1 ? 300 : 3_900),
    ...((copied === "all" || index === (copied === "first" ? 0 : parts - 1)) && { metadata }),
  }));
}

function slack(messages: Post[], { pageSize = 200, response = {} }: { pageSize?: number; response?: object } = {}) {
  const calls: string[] = [];
  const fetch = async (url: string | URL, init?: { body?: unknown }) => {
    const method = new URL(url).pathname.split("/").at(-1)!;
    const params = new URLSearchParams(String(init?.body));
    calls.push(method);
    if (method === "auth.test") return Response.json({ ok: true, user_id: botUser, team_id: "T1" });
    if (method === "chat.postMessage") return Response.json({ ok: true, channel, ...response });
    const thread = params.get("ts");
    const [oldest, latest] = [params.get("oldest") ?? "", params.get("latest") ?? "9"];
    const found = thread === null
      ? messages.filter(({ ts, thread_ts }) => !thread_ts && ts > oldest && ts < latest).sort((a, b) => a.ts < b.ts ? 1 : -1)
      : messages.filter(({ ts, thread_ts }) => ts === thread || (thread_ts === thread && ts > oldest)).sort((a, b) => a.ts < b.ts ? -1 : 1);
    const start = Number(params.get("cursor"));
    const end = start + Math.min(pageSize, Number(params.get("limit") ?? pageSize));
    return Response.json({
      ok: true, messages: found.slice(start, end), has_more: end < found.length,
      response_metadata: { next_cursor: end < found.length ? String(end) : "" },
    });
  };
  const provider = new SlackProvider({ appToken: "xapp-test", botToken: "xoxb-test", subscribe: async () => {}, webOptions: { fetch } });
  return { provider, calls };
}

const messageIds = (posts: Post[]) => posts.map(({ ts }) => ts);

describe("sending a message that Slack splits", () => {
  const parts = [at(1), at(1.1), at(1.2)];
  const response = { ts: parts[2], split_message_timestamps: parts };
  const send = { destination: { channel }, text: longText, displayName: "Agent" };

  it("returns the first part, with the later ones", async () => {
    expect(await slack([], { response }).provider.send({ ...send, route })).toEqual({ channel, ts: parts[0], laterParts: parts.slice(1) });
  });

  it("returns only the first part in a thread, because the later ones share the thread", async () => {
    const { provider } = slack([], { response });
    expect(await provider.send({ ...send, route, destination: { channel, thread: at(0) } })).toEqual({ channel, ts: parts[0] });
  });

  it.each([
    ["no list", undefined], ["an empty list", []], ["a list of something else", [1, null, "x", ""]], ["another type", "1700000000.000001"],
  ])("returns the message itself for %s", async (_, listed) => {
    const { provider } = slack([], { response: { ts: parts[2], split_message_timestamps: listed } });
    expect(await provider.send({ ...send, route })).toEqual({ channel, ts: parts[2] });
  });

  it("records the length of the text", () => {
    expect(messageMetadata("short", "send-1", route)?.event_payload).toEqual({ ...route, relayUuid: "send-1", textLength: "5" });
    expect(messageMetadata(longText, "send-1", undefined)).toEqual({
      event_type: "chorus_notice", event_payload: { relayUuid: "send-1", textLength: "8500" },
    });
    expect(messageMetadata(longText, undefined, undefined)).toBeUndefined();
  });
});

describe.each<Copied>(["all", "first", "last"])("a split message with its metadata on: %s", copied => {
  it("is recognized under each of its parts", async () => {
    const posts = split(0, copied);
    const notice = split(100, copied, { sendId: "notice-1", about: null });
    const { provider } = slack([...posts, ...notice]);
    for (const thread of messageIds(posts)) expect(await provider.ownThreadRoute({ channel, thread })).toEqual(route);
    for (const thread of messageIds(notice)) expect(await provider.ownThreadRoute({ channel, thread })).toEqual({ sendId: "notice-1" });
  });

  it.each([1, 2, 200])("is found with all its parts (page size %d)", async pageSize => {
    const posts = split(0, copied, { sendId: "send-1" });
    const others = [-60, -40, 40, 60].map(seconds => ({ ts: at(seconds), user: "UPERSON", text: "hi" }));
    const { provider } = slack([...posts, ...others], { pageSize });
    const [ts, ...laterParts] = messageIds(posts);
    expect(await provider.findRelayedMessage({ channel, after: "1", sendId: "send-1" })).toEqual({ channel, ts, laterParts });
  });

  it("is found by its first part in a thread", async () => {
    const thread = at(-100);
    const posts = split(0, copied, { sendId: "send-1" }).map(post => ({ ...post, thread_ts: thread }));
    const { provider } = slack([{ ts: thread, user: "UPERSON", text: "question" }, ...posts], { pageSize: 2 });
    expect(await provider.findRelayedMessage({ channel, thread, after: "1", sendId: "send-1" })).toEqual({ channel, ts: posts[0].ts });
  });
});

describe("a part without metadata", () => {
  const other = { ...route, entityUuid: "task-2" };
  const unknownNotice = { sendId: "" };
  const [first, second, third] = split(0, "first", { sendId: "send-1" });
  const routeOf = (posts: Post[], thread: string) => slack(posts).provider.ownThreadRoute({ channel, thread });

  it("is not guessed when another message of the same agent was split at about the same time", async () => {
    for (const copied of ["first", "last"] as const) {
      const posts = split(0, copied, { sendId: "send-1" });
      const confusing = split(0.05, copied, { sendId: "send-2", about: other });
      expect(await routeOf([...posts, ...confusing], posts[1].ts)).toBeUndefined();
      const { provider } = slack([...posts, ...confusing]);
      const labelled = posts.find(({ metadata }) => metadata)!;
      expect(await provider.findRelayedMessage({ channel, after: "1", sendId: "send-1" })).toEqual({ channel, ts: labelled.ts });
    }
  });

  it("is not taken for a part of another agent's, a whole, an old or a foreign message", async () => {
    const whole = { ts: at(-1), user: botUser, username: "Agent", text: "Done", metadata: messageMetadata("Done", "send-2", other) };
    const nearlySplit = "y".repeat(3_800);
    for (const post of [
      { ...first, username: "Someone else" }, { ...first, ts: at(-11) }, { ...first, user: "UFORGER" }, whole,
      { ...whole, metadata: messageMetadata("Done  ", "send-2", other) },
      { ...whole, text: nearlySplit, metadata: messageMetadata(nearlySplit, "send-2", other) },
      { ...first, metadata: { event_type: "other_app", event_payload: route } },
    ]) expect(await routeOf([post, second, third], third.ts)).toBeUndefined();
  });

  it("is recognized beside whole messages and another agent's split message", async () => {
    const whole = { ts: at(-0.05), user: botUser, username: "Agent", text: "Done", metadata: messageMetadata("Done", "send-2", other) };
    const posts = [first, second, third, whole, ...split(0.05, "first", { username: "Someone else", about: other })];
    for (const { ts } of [second, third]) expect(await routeOf(posts, ts)).toEqual(route);
  });

  it("is never guessed beside a message whose length is not known, because an older version sent it", async () => {
    const older = (posts: Post[]) => posts.map(({ metadata, ...post }) => {
      if (!metadata) return post;
      const { event_type, event_payload: { textLength: _, ...event_payload } } = metadata as NonNullable<ReturnType<typeof messageMetadata>>;
      return { ...post, metadata: { event_type, event_payload } };
    });
    for (const copied of ["first", "last"] as const) {
      const isLabelled = ({ metadata }: Post) => Boolean(metadata);
      const post = older(split(0, copied, { sendId: "send-1" }));
      const notice = older(split(0, copied, { sendId: "notice-1", about: null }));
      const newer = split(0.05, copied, { sendId: "send-2", about: other });
      for (const beside of [[], newer]) {
        for (const { ts } of post.filter(message => !isLabelled(message))) expect(await routeOf([...post, ...beside], ts)).toBeUndefined();
        for (const { ts } of notice.filter(message => !isLabelled(message))) expect(await routeOf([...notice, ...beside], ts)).toEqual(unknownNotice);
      }
      const { provider } = slack([...post, ...newer]);
      expect(await provider.findRelayedMessage({ channel, after: "1", sendId: "send-2" })).toEqual({ channel, ts: newer.find(isLabelled)!.ts });
    }
  });

  it("is not guessed when there are more messages around it than one page holds", async () => {
    const { provider } = slack([first, second, third], { pageSize: 2 });
    expect(await provider.ownThreadRoute({ channel, thread: third.ts })).toEqual(unknownNotice);
  });

  it("counts as a part of an unknown notice when it may belong to one", async () => {
    const notice = split(0.05, "first", { sendId: "notice-1", about: null });
    for (const { ts } of [second, notice[1]]) expect(await routeOf([first, second, third, ...notice], ts)).toEqual(unknownNotice);
  });

  it("is looked up only for a message of ours", async () => {
    const { provider, calls } = slack([first, { ...second, user: "UPERSON" }]);
    expect(await provider.ownThreadRoute({ channel, thread: second.ts })).toBeUndefined();
    expect(calls).not.toContain("conversations.history");
  });
});

it("routes replies under a post about no item from its record", async () => {
  const { provider } = slack([{ ts: at(0), user: botUser, text: "hi", metadata: messageMetadata("hi", undefined, { agentUuid: "agent-1" }) }]);
  expect(await provider.ownThreadRoute({ channel, thread: at(0) })).toBeUndefined();
});
