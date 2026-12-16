import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { acquireExternalConnectionLock } from "../connection-lock";
import { notifySlackHealth, recordSlackOutbound } from "../health";
import { registerPublicTools } from "@/mcp/tools/public";
import { InboundQueue, type InboundDelivery } from "../inbound";
import { SlackProvider } from "../slack";
import { SocketWatchdog } from "../watchdog";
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

function slack(queue: InboundQueue, socket: TestSocket, pages = new Map<string, object | Response>(), replacement = socket) {
  const sockets = [socket, replacement];
  const request = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
    const method = String(url).split("/").at(-1);
    const args = new URLSearchParams(String(options?.body ?? ""));
    const defaultResponse = method === "auth.test" ? { user_id: "UBOT" }
      : method === "conversations.open" ? { channel: { id: channel } }
      : { messages: [] };
    const apiResponse = pages.get(`${method}:${args.get("cursor") ?? ""}`) ?? defaultResponse;
    return apiResponse instanceof Response ? apiResponse : Response.json({ ok: true, ...apiResponse });
  });
  const provider = new SlackProvider({
    appToken: "test-app", botToken: "test-bot", subscribe: (subscription) => queue.subscribe(subscription),
    createSocket: () => sockets.shift()!, webOptions: { fetch: request },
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

  it("reports shared health through MCP and notifies both workspace admins on the ops entity", async () => {
    const company = await db.company.create({ data: { name: "Slack ops fixture" } });
    const otherCompany = await db.company.create({ data: { name: "Other workspace" } });
    const project = await db.project.create({ data: { companyUuid: company.uuid, name: "Ops", visibility: "public" } });
    const agent = await db.agent.create({ data: { companyUuid: company.uuid, name: "Health reader" } });
    const ideaData = { companyUuid: company.uuid, projectUuid: project.uuid, createdByUuid: agent.uuid };
    const dm = await db.idea.create({ data: { ...ideaData, title: "Default DM" } });
    const ops = await db.idea.create({ data: { ...ideaData, title: "Slack ops" } });
    const admins = await Promise.all(["admin1", "admin2"].map(oidcSub =>
      db.user.create({ data: { companyUuid: company.uuid, oidcSub, workspaceAdmin: true } }),
    ));
    const member = await db.user.create({ data: { companyUuid: company.uuid, oidcSub: "member" } });
    await db.user.create({ data: { companyUuid: otherCompany.uuid, oidcSub: "other", workspaceAdmin: true } });

    const lock = await acquireExternalConnectionLock("slack", dedicatedClient());
    expect(lock).toBeDefined();
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${ops.uuid}`);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", `idea:${dm.uuid}`);
    try {
      const now = new Date();
      await lock!.publishHealth({
        state: "unhealthy", connected: false, errorCount: 20, lastInboundAt: now, lastRebuildAt: now,
      });
      await recordSlackOutbound({ at: now, ok: true });
      await recordSlackOutbound({ at: new Date(+now - 1), ok: false });

      type Handler = () => Promise<{ isError: boolean; content: [{ text: string }] }>;
      const callHealth = (companyUuid = company.uuid) => {
        const handlers: Record<string, Handler> = {};
        registerPublicTools({ registerTool: (name: string, _config: unknown, handler: Handler) => {
          handlers[name] = handler;
        } } as never, {
          type: "agent", companyUuid, actorUuid: agent.uuid, agentName: agent.name, roles: [], permissions: [],
        });
        return handlers.chorus_external_health();
      };
      const { isError, content } = await callHealth();
      expect(isError).toBe(false);
      expect(JSON.parse(content[0].text)).toMatchObject({
        inbound: { state: "unhealthy", connected: false, errorCount: 20, lastEventAgeMs: expect.any(Number), lastRebuildAt: now.toISOString() },
        outbound: { state: "healthy", lastResultAt: now.toISOString() },
      });
      expect((await callHealth(otherCompany.uuid)).isError).toBe(true);

      await notifySlackHealth("unhealthy");
      await notifySlackHealth("recovered");
      const notifications = await db.notification.findMany({
        where: { entityUuid: ops.uuid },
        select: { action: true, projectUuid: true, recipientUuid: true },
      });
      expect(notifications).toHaveLength(4);
      for (const admin of admins) {
        expect(notifications.filter(row => row.recipientUuid === admin.uuid)).toEqual(expect.arrayContaining([
          { action: "external_inbound_unhealthy", projectUuid: project.uuid, recipientUuid: admin.uuid },
          { action: "external_inbound_recovered", projectUuid: project.uuid, recipientUuid: admin.uuid },
        ]));
      }

      vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", undefined);
      await notifySlackHealth("rebuild_failed");
      expect(await db.notification.count({
        where: { entityUuid: dm.uuid, action: "external_inbound_rebuild_failed" },
      })).toBe(2);
      const privateProject = await db.project.create({
        data: { companyUuid: company.uuid, name: "Private ops", visibility: "private" },
      });
      await db.projectMember.createMany({ data: [project.uuid, privateProject.uuid].map(projectUuid => ({
        companyUuid: company.uuid, projectUuid, userUuid: member.uuid, role: "admin",
      })) });
      await db.idea.update({ where: { uuid: ops.uuid }, data: { projectUuid: privateProject.uuid } });
      vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${ops.uuid}`);
      await notifySlackHealth("unhealthy");
      expect(await db.notification.count({
        where: { entityUuid: dm.uuid, action: "external_inbound_unhealthy" },
      })).toBe(2);

      await db.project.update({ where: { uuid: project.uuid }, data: { visibility: "private" } });
      await notifySlackHealth("recovered");
      const privateFallback = await db.notification.findMany({
        where: { companyUuid: company.uuid, projectUuid: "", action: "external_inbound_recovered" },
        select: { recipientUuid: true, entityUuid: true, entityTitle: true, projectName: true },
      });
      expect(privateFallback).toHaveLength(2);
      expect(privateFallback).toEqual(expect.arrayContaining(admins.map(admin => ({
        recipientUuid: admin.uuid, entityUuid: "", entityTitle: "Slack", projectName: "",
      }))));
      expect(await db.notification.count({
        where: { companyUuid: otherCompany.uuid, action: { startsWith: "external_inbound_" } },
      })).toBe(0);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
      expect((await callHealth()).isError).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await lock?.close();
      await db.externalConnectionLock.deleteMany({ where: { provider: "slack" } });
      const companyUuid = { in: [company.uuid, otherCompany.uuid] };
      await db.notification.deleteMany({ where: { companyUuid } });
      await db.idea.deleteMany({ where: { companyUuid } });
      await db.project.deleteMany({ where: { companyUuid } });
      await db.agent.deleteMany({ where: { companyUuid } });
      await db.user.deleteMany({ where: { companyUuid } });
      await db.company.deleteMany({ where: { uuid: companyUuid } });
    }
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
    const replacement = new TestSocket();
    const pages = new Map<string, object | Response>([
      ["conversations.history:", {
        messages: [message(later), message(next, { user: "UBOT" })],
        response_metadata: { next_cursor: "next" },
      }],
      ["conversations.history:next", { messages: [message(early)] }],
      ["conversations.replies:", { messages: [message(top), message(early, { thread_ts: top })] }],
    ]);
    const { provider, request } = slack(queue, socket, pages, replacement);
    await provider.subscribe({ channel: threadChannel, thread: top });
    const delivered: InboundDelivery[] = [];
    const worker = new InboundWorker(
      queue, async () => ({ channel: await provider.openDirectMessage("UADMIN"), after: top }),
      query => provider.readInbound(query),
      14 * 24 * 60 * 60 * 1000, () => async (event) => { delivered.push(event); }, () => true,
    );
    await worker.tick();
    expect(request).not.toHaveBeenCalled();
    provider.onInbound((event) => queue.persist(event));
    const watchdog = new SocketWatchdog(provider, connected => worker.setConnected(connected), vi.fn());
    await watchdog.tick();
    const liveAck = envelope(socket, message(live, { channel, user: "UOTHER" }));
    await vi.waitFor(() => expect(liveAck).toHaveBeenCalledOnce());
    await worker.tick();

    expect(delivered.filter(event => event.message.channel === channel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true], [later, true], [live, false]]);
    expect(delivered.filter(event => event.message.channel === threadChannel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true]]);
    expect(delivered[0].message.originalAt).toEqual(new Date(Number(early) * 1000));

    for (let i = 0; i < 20; i++) socket.emit("error", new Error("BrokenPipe"));
    pages.set("conversations.history:", {
      messages: [message(next)], response_metadata: { next_cursor: "limited-page" },
    });
    pages.set("conversations.replies:", { messages: [message(next, { thread_ts: top })] });
    pages.set("conversations.history:limited-page", new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
    await watchdog.tick();
    const retryStart = Date.now();
    await worker.tick();
    await worker.tick();
    expect(request.mock.calls.filter(([, options]) =>
      new URLSearchParams(String(options?.body)).get("cursor") === "limited-page",
    )).toHaveLength(1);
    expect(delivered.some(event => event.message.channel === threadChannel && event.message.ts === next)).toBe(true);
    expect(delivered.some(event => event.message.channel === channel && event.message.ts === next)).toBe(false);
    pages.set("conversations.history:limited-page", { messages: [message(live)] });
    await vi.waitFor(async () => {
      await worker.tick();
      expect(delivered.some(event => event.message.channel === channel && event.message.ts === next)).toBe(true);
    }, { timeout: 2_000 });
    expect(Date.now() - retryStart).toBeGreaterThanOrEqual(1_000);
    const historyCursors = request.mock.calls.filter(([url]) => String(url).endsWith("conversations.history"))
      .map(([, options]) => new URLSearchParams(String(options?.body)).get("cursor"));
    expect(historyCursors).toEqual([null, "next", null, "limited-page", "limited-page"]);
    expect(delivered.filter(event => event.message.channel === channel).map(event => [event.message.ts, event.late]))
      .toEqual([[early, true], [later, true], [live, false], [next, true]]);
    const historyRequests = request.mock.calls.filter(([url]) => String(url).endsWith("conversations.history"));
    expect(new URLSearchParams(String(historyRequests[0][1]?.body)).get("oldest")).toBe(top);
    expect(new URLSearchParams(String(historyRequests.at(-1)?.[1]?.body)).get("oldest")).toBe(later);
    await watchdog.stop();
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
