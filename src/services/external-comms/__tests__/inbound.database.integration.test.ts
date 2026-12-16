import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { acquireExternalConnectionLock } from "../connection-lock";
import { InboundQueue, type InboundDelivery } from "../inbound";
import { SlackProvider } from "../slack";
import { InboundWorker } from "../worker";

const database = vi.hoisted(() => ({ client: null as PrismaClient | null }));
vi.mock("@/lib/prisma", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/prisma")>(),
  get prisma() { return database.client; },
}));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const top = "1765850000.000001";
const early = "1765850001.000002";
const later = "1765850002.000003";
const live = "1765850003.000004";
const next = "1765850004.000005";
const channel = "D123";
const threadChannel = "C123";
const message = (ts: string, extras: Record<string, unknown> = {}) => ({
  type: "message", ts, user: "UADMIN", text: ts, ...extras,
});

class TestSocket extends EventEmitter {
  start = async () => { this.emit("connected"); };
  disconnect = async () => { this.emit("disconnected"); };
}

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

function slack(queue: InboundQueue, socket: TestSocket, pages = new Map<string, object>()) {
  const request = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    const method = String(url).split("/").at(-1);
    const args = new URLSearchParams(String(options?.body ?? ""));
    const defaultResponse = method === "auth.test" ? { user_id: "UBOT" }
      : method === "conversations.open" ? { channel: { id: channel } }
      : { messages: [] };
    const apiResponse = pages.get(`${method}:${args.get("cursor") ?? ""}`) ?? defaultResponse;
    return Response.json({ ok: true, ...apiResponse });
  });
  const provider = new SlackProvider({
    appToken: "test-app", botToken: "test-bot", subscribe: (subscription) => queue.subscribe(subscription),
    createSocket: () => socket, webOptions: { fetch: request },
  });
  return { provider, request };
}

function envelope(socket: TestSocket, event: Record<string, unknown>, ack = vi.fn(async () => {})) {
  socket.emit("slack_event", { type: "events_api", body: { event }, ack });
  return ack;
}

describe.skipIf(!databaseUrl)("external inbound on PostgreSQL", () => {
  let db: PrismaClient;
  const ids: string[] = [];

  beforeAll(() => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    database.client = db;
  });

  afterAll(async () => {
    if (!db) return;
    await db.externalInboundEvent.deleteMany({ where: { provider: { in: ids } } });
    await db.externalConversation.deleteMany({ where: { provider: { in: ids } } });
    await db.externalConnectionLock.deleteMany({ where: { provider: { in: ids } } });
    await db.$disconnect();
  });

  function makeQueue() {
    const id = randomUUID();
    ids.push(id);
    return { id, queue: new InboundQueue(id) };
  }

  function dedicatedClient() {
    return new pg.Client({ connectionString: databaseUrl });
  }

  it("gives two workers exclusive socket ownership and permits takeover on close", async () => {
    const { id } = makeQueue();
    const [first, second] = await Promise.all([
      acquireExternalConnectionLock(id, dedicatedClient()),
      acquireExternalConnectionLock(id, dedicatedClient()),
    ]);
    const owners = [first, second].filter(lock => lock !== undefined);
    try {
      expect(owners).toHaveLength(1);
      expect(await acquireExternalConnectionLock(id, dedicatedClient())).toBeUndefined();
    } finally {
      await Promise.all(owners.map(lock => lock.close()));
    }
    const replacement = await acquireExternalConnectionLock(id, dedicatedClient());
    expect(replacement).toBeDefined();
    await replacement?.close();
  });

  it("acks only after a committed insert and deduplicates retransmits and replay", async () => {
    const { queue, id } = makeQueue();
    const socket = new TestSocket();
    const { provider } = slack(queue, socket);
    const ready = latch();
    const write = latch();
    const waitForAck = latch();
    let failWrite = false;
    const received = vi.fn(async (event) => {
      if (failWrite) throw new Error("write failed");
      ready.open();
      await write.wait;
      await queue.persist(event);
    });
    provider.onInbound(received);
    await provider.connect({ connected() {}, disconnected() {}, error() {} });

    const ack = envelope(socket, message(early, { channel }), vi.fn(async () => {
      const rows = await db.externalInboundEvent.count({ where: { provider: id } });
      expect(rows).toBe(1);
      waitForAck.open();
    }));
    await ready.wait;
    expect(await db.externalInboundEvent.count({ where: { provider: id } })).toBe(0);
    expect(ack).not.toHaveBeenCalled();
    write.open();
    await waitForAck.wait;

    const duplicate = envelope(socket, message(early, { channel }));
    const bot = envelope(socket, message(later, { channel, bot_id: "BBOT" }));
    const ownUser = envelope(socket, message(later, { channel, user: "UBOT" }));
    await vi.waitFor(() => {
      expect(duplicate).toHaveBeenCalledOnce();
      expect(bot).toHaveBeenCalledOnce();
      expect(ownUser).toHaveBeenCalledOnce();
    });
    expect(received).toHaveBeenCalledTimes(2);

    failWrite = true;
    const rejected = envelope(socket, message(live, { channel }));
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(3));
    expect(rejected).not.toHaveBeenCalled();

    const deliver = vi.fn();
    await queue.drain(deliver, [], () => true);
    await queue.backfill({ channel }, async () => ({ messages: [received.mock.calls[0][0]] }), () => true);
    await queue.drain(deliver, [], () => true);
    expect(deliver).toHaveBeenCalledOnce();
    await provider.disconnect();
  });

  it("replays paginated DM history and subscribed thread replies in order, with a rebuild gap", async () => {
    const { queue } = makeQueue();
    const socket = new TestSocket();
    const pages = new Map<string, object>([
      ["conversations.history:", {
        messages: [message(later), message(next, { user: "UBOT" })],
        response_metadata: { next_cursor: "next" },
      }],
      ["conversations.history:next", { messages: [message(early)] }],
      ["conversations.replies:", { messages: [message(top), message(early, { thread_ts: top })] }],
    ]);
    const { provider, request } = slack(queue, socket, pages);
    await provider.subscribe({ channel: threadChannel, thread: top });
    const delivered: InboundDelivery[] = [];
    const worker = new InboundWorker(
      queue, async () => ({ channel: await provider.openDirectMessage("UADMIN"), after: top }),
      (query) => provider.readInbound(query),
      14 * 24 * 60 * 60 * 1000, () => async (event) => { delivered.push(event); }, () => true,
    );
    await worker.tick();
    expect(request).not.toHaveBeenCalled();
    provider.onInbound((event) => queue.persist(event));
    const lifecycle = {
      connected: () => worker.setConnected(true),
      disconnected: () => worker.setConnected(false),
      error() {},
    };
    await provider.connect(lifecycle);
    const liveAck = envelope(socket, message(live, { channel, user: "UOTHER" }));
    await vi.waitFor(() => expect(liveAck).toHaveBeenCalledOnce());
    await worker.tick();

    expect(delivered.filter(event => event.message.channel === channel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true], [later, true], [live, false]]);
    expect(delivered.filter(event => event.message.channel === threadChannel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true]]);
    expect(delivered[0].message.originalAt).toEqual(new Date(Number(early) * 1000));

    socket.emit("disconnected");
    pages.set("conversations.history:", { messages: [message(next), message(live)] });
    await provider.connect(lifecycle);
    await worker.tick();
    await worker.tick();
    expect(delivered.filter(event => event.message.channel === channel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true], [later, true], [live, false], [next, true]]);
    const historyRequests = request.mock.calls.filter(([url]) => String(url).endsWith("conversations.history"));
    expect(new URLSearchParams(String(historyRequests[0][1]?.body)).get("oldest")).toBe(top);
    expect(new URLSearchParams(String(historyRequests.at(-1)?.[1]?.body)).get("oldest")).toBe(later);
    await provider.disconnect();
  });

  it("backfills and drains subscribed threads when Slack cannot open the admin DM", async () => {
    const { queue } = makeQueue();
    const socket = new TestSocket();
    const pages = new Map<string, object>([
      ["conversations.open:", { ok: false, error: "user_not_found" }],
      ["conversations.replies:", { messages: [message(early, { thread_ts: top })] }],
    ]);
    const { provider, request } = slack(queue, socket, pages);
    await provider.subscribe({ channel: threadChannel, thread: top });
    const workerStartedAt = Date.now();
    const deliver = vi.fn();
    const worker = new InboundWorker(
      queue, async () => ({ channel: await provider.openDirectMessage("UADMIN") }),
      (query) => provider.readInbound(query), 14 * 24 * 60 * 60 * 1000, () => deliver, () => true,
    );
    worker.setConnected(true);

    await worker.tick();
    expect(deliver.mock.calls.map(([event]) => [event.message.channel, event.message.ts, event.late]))
      .toEqual([[threadChannel, early, true]]);
    await worker.tick();
    expect(request.mock.calls.filter(([url]) => String(url).endsWith("conversations.open"))).toHaveLength(1);

    pages.delete("conversations.open:");
    pages.set("conversations.history:", { messages: [message(later)] });
    const now = vi.spyOn(Date, "now").mockReturnValue(workerStartedAt + 16_000);
    try {
      await worker.tick();
    } finally {
      now.mockRestore();
    }
    expect(deliver.mock.calls.map(([event]) => [event.message.channel, event.message.ts]))
      .toEqual([[threadChannel, early], [channel, later]]);
  });

  it("rolls back a failed delivery and delays its later replies while other threads progress", async () => {
    const { queue, id } = makeQueue();
    for (const [ts, thread] of [[early, top], [later, top], [live, "other"]]) {
      await queue.persist({ channel: threadChannel, thread, ts, originalAt: new Date(Number(ts) * 1000), text: ts, raw: {} });
    }
    const attempted: string[] = [];
    await queue.drain(async ({ message }, tx) => {
      attempted.push(message.ts);
      if (message.ts === early) {
        await tx.externalConnectionLock.create({ data: { provider: id } });
        throw new Error("rollback");
      }
    }, [], () => true);
    expect(attempted).toEqual([early, live]);
    expect(await db.externalConnectionLock.findUnique({ where: { provider: id } })).toBeNull();
    const resumed: string[] = [];
    await queue.drain(async ({ message }) => { resumed.push(message.ts); }, [], () => true);
    expect(resumed).toEqual([early, later]);
  });
});
