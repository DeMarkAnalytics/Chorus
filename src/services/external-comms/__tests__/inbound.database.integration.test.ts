import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
import { acquireExternalConnectionLock } from "../connection-lock";
import { flushHealthNotice, recordOutbound } from "../health";
import { registerExternalCommsTools } from "@/mcp/tools/external-comms";
import { InboundQueue, type InboundDelivery } from "../inbound";
import { ReplayRateLimited } from "../provider";
import { SlackProvider } from "../providers/slack/adapter";
import { SocketWatchdog, type HealthNotice } from "../watchdog";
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
    const defaultResponse = method === "auth.test" ? { user_id: "UBOT", bot_id: "BBOT", team_id: "TLOCAL" }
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
  socket.emit("slack_event", { type: "events_api", body: { team_id: "TLOCAL", event }, ack });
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

  async function start(provider: string) {
    const client = dedicatedClient();
    const lock = (await acquireExternalConnectionLock(provider, client))!;
    const kill = async () => {
      const { rows: [{ pid }] } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await db.$queryRaw`SELECT pg_terminate_backend(${pid}::int)`;
      await vi.waitFor(() => expect(lock.signal.aborted).toBe(true));
      await lock.close();
    };
    return { lock, kill };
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
      await owners[0]!.publishHealth({ state: "healthy", connected: true, errorCount: 0, lastRebuildAt: undefined, outage: undefined });
    } finally {
      await Promise.all(owners.map(lock => lock.close()));
    }
    const replacement = await acquireExternalConnectionLock(id, dedicatedClient());
    expect(replacement?.outage).toBeUndefined();
    expect(await db.externalConnectionLock.findUnique({ where: { provider: id } }))
      .toMatchObject({ pendingHealthNotices: [] });
    await replacement?.close();
  });

  describe("an outage across a restart", () => {
    type Lock = NonNullable<Awaited<ReturnType<typeof acquireExternalConnectionLock>>>;
    const healthy = { state: "healthy", connected: true, errorCount: 0, lastRebuildAt: undefined, outage: undefined } as const;
    const row = (provider: string) => db.externalConnectionLock.findUniqueOrThrow({ where: { provider } });
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const expectSince = (outage: { since: Date } | undefined, since: Date) => expect(Math.abs(+outage!.since - +since)).toBeLessThan(5_000);

    /** Runs the connection for some seconds from now, as the loop that owns it does, and returns the queued notices. */
    async function run(provider: string, lock: Lock, { seconds, works }: { seconds: number; works: boolean }) {
      const startedAt = Date.now();
      const notices: HealthNotice[] = [];
      const watchdog = new SocketWatchdog({
        connect: async lifecycle => {
          if (!works) throw new Error("Unavailable");
          lifecycle.connected();
        },
        disconnect: async () => {},
      }, () => {}, notice => { notices.push(notice); }, lock.outage);
      vi.useFakeTimers({ toFake: ["Date"], now: startedAt });
      try {
        for (let second = 0; second <= seconds; second++) {
          vi.setSystemTime(startedAt + second * 1_000);
          await watchdog.tick();
        }
        await lock.publishHealth(watchdog.snapshot(), notices);
      } finally {
        vi.useRealTimers();
      }
      return (await row(provider)).pendingHealthNotices;
    }

    it("is quiet when a new process takes over from a healthy one, and starts at its last report", async () => {
      const { id } = makeQueue();
      const first = await start(id);
      await first.lock.publishHealth(healthy);
      await first.kill();
      const lastReport = minutesAgo(1);
      await db.externalConnectionLock.update({ where: { provider: id }, data: { inboundUpdatedAt: lastReport } });

      const { lock } = await start(id);
      try {
        expect(lock.outage).toEqual({ since: lastReport, reported: false });
        // The health tool shows the outage at once.
        expect(await row(id)).toMatchObject({
          inboundState: "unhealthy", inboundConnected: false, pendingHealthNotices: [], unhealthySince: lastReport, unhealthyReported: false,
        });
        expect(await run(id, lock, { seconds: 31, works: true })).toEqual([]);
        expect(await row(id)).toMatchObject({ inboundState: "healthy", unhealthySince: null, unhealthyReported: false });
      } finally {
        await lock.close();
      }
    });

    it("is reported once, and its end once, over several restarts", async () => {
      const { id } = makeQueue();
      const first = await start(id);
      expect(await run(id, first.lock, { seconds: 120, works: false })).toEqual([]);
      const since = (await row(id)).unhealthySince!;
      await first.kill();

      const second = await start(id);
      expect(second.lock.outage).toEqual({ since, reported: false });
      expect((await run(id, second.lock, { seconds: 200, works: false }))).toEqual([]);
      await second.kill();

      // The second process ran in simulated time, so move the start back by what has passed.
      await db.externalConnectionLock.update({ where: { provider: id }, data: { unhealthySince: minutesAgo(4.5) } });
      const third = await start(id);
      expect(await run(id, third.lock, { seconds: 32, works: false })).toEqual(["unhealthy"]);
      await third.kill();

      const fourth = await start(id);
      expect(fourth.lock.outage).toMatchObject({ reported: true });
      expect(await run(id, fourth.lock, { seconds: 60, works: false })).toEqual(["unhealthy", "rebuild_failed"]);
      await fourth.kill();

      const fifth = await start(id);
      try {
        expect(await run(id, fifth.lock, { seconds: 31, works: true })).toEqual(["unhealthy", "rebuild_failed", "recovered"]);
      } finally {
        await fifth.lock.close();
      }
    });

    it("is reported after a restart that took longer than five minutes", async () => {
      const { id } = makeQueue();
      const first = await start(id);
      await first.lock.publishHealth(healthy);
      await first.kill();
      await db.externalConnectionLock.update({ where: { provider: id }, data: { inboundUpdatedAt: minutesAgo(6) } });
      const { lock } = await start(id);
      try {
        expect(await run(id, lock, { seconds: 31, works: true })).toEqual(["unhealthy", "recovered"]);
      } finally {
        await lock.close();
      }
    });

    it("that an older version reported still gets its end", async () => {
      const { id } = makeQueue();
      const lastReport = minutesAgo(1);
      await db.externalConnectionLock.create({ data: { provider: id, inboundState: "unhealthy", inboundUpdatedAt: lastReport } });
      const { lock } = await start(id);
      try {
        expect(lock.outage).toEqual({ since: lastReport, reported: true });
        expect(await run(id, lock, { seconds: 31, works: true })).toEqual(["recovered"]);
      } finally {
        await lock.close();
      }
    });

    it("ends without a notice when the provider is switched off, but not when its settings change", async () => {
      for (const switchedOff of [true, false]) {
        const { id } = makeQueue();
        const first = await start(id);
        await run(id, first.lock, { seconds: 10, works: false });
        const { unhealthySince } = await row(id);
        await first.lock.close({ switchedOff });
        const { lock } = await start(id);
        try {
          if (switchedOff) expect(lock.outage).toBeUndefined();
          else expectSince(lock.outage, unhealthySince!);
        } finally {
          await lock.close();
        }
      }
    });

    it("that was reported keeps its end when the provider is switched off", async () => {
      const { id } = makeQueue();
      const first = await start(id);
      await first.lock.publishHealth({ ...healthy, state: "unhealthy", connected: false, outage: { since: minutesAgo(10), reported: true } }, ["unhealthy"]);
      await first.lock.close({ switchedOff: true });
      const { lock } = await start(id);
      try {
        expect(await run(id, lock, { seconds: 31, works: true })).toEqual(["unhealthy", "recovered"]);
      } finally {
        await lock.close();
      }
    });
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

    const first = await start("slack");
    let { lock } = first;
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${ops.uuid}`);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", `idea:${dm.uuid}`);
    try {
      const now = new Date();
      await lock.publishHealth({
        state: "healthy", connected: true, errorCount: 20, lastInboundAt: now, lastRebuildAt: now, outage: undefined,
      });
      await first.kill();
      await db.externalConnectionLock.update({ where: { provider: "slack" }, data: { inboundUpdatedAt: new Date(+now - 6 * 60_000) } });
      lock = (await acquireExternalConnectionLock("slack", dedicatedClient()))!;
      await recordOutbound("slack", { at: now, ok: true });
      await recordOutbound("slack", { at: new Date(+now - 1), ok: false });

      type Handler = (input: object) => Promise<{ isError: boolean; content: [{ text: string }] }>;
      const callHealth = (companyUuid = company.uuid) => {
        const handlers: Record<string, Handler> = {};
        registerExternalCommsTools({ registerTool: (name: string, _config: unknown, handler: Handler) => {
          handlers[name] = handler;
        } } as never, {
          type: "agent", companyUuid, actorUuid: agent.uuid, agentName: agent.name, roles: [], permissions: [],
        });
        return handlers.chorus_external_health({});
      };
      const { isError, content } = await callHealth();
      expect(isError).toBe(false);
      expect(JSON.parse(content[0].text)).toMatchObject({
        inbound: { state: "unhealthy", connected: false, errorCount: 20, lastEventAgeMs: expect.any(Number), lastRebuildAt: now.toISOString() },
        outbound: { state: "healthy", lastResultAt: now.toISOString() },
      });
      expect((await callHealth(otherCompany.uuid)).isError).toBe(true);

      const recovery: HealthNotice[] = [];
      const watchdog = new SocketWatchdog({
        connect: async lifecycle => { lifecycle.connected(); },
        disconnect: async () => {},
      }, () => {}, notice => { recovery.push(notice); }, lock.outage);
      const startedAt = Date.now();
      await watchdog.tick(startedAt);
      expect(watchdog.snapshot().state).toBe("unhealthy");
      await watchdog.tick(startedAt + 31_000);
      await lock.publishHealth(watchdog.snapshot(startedAt + 31_000), recovery);
      await flushHealthNotice("slack", () => true);
      expect(await db.notification.count({ where: { entityUuid: ops.uuid, action: "external_inbound_recovered" } })).toBe(0);
      await Promise.all([flushHealthNotice("slack", () => true), flushHealthNotice("slack", () => true)]);
      await watchdog.stop();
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

      async function notifySlackHealth(notice: HealthNotice) {
        await lock.publishHealth(watchdog.snapshot(), [notice]);
        await flushHealthNotice("slack", () => true);
      }

      const otherProject = await db.project.create({ data: { companyUuid: otherCompany.uuid, name: "Other ops" } });
      const otherOps = await db.idea.create({ data: {
        companyUuid: otherCompany.uuid, projectUuid: otherProject.uuid, createdByUuid: agent.uuid, title: "Other workspace",
      } });
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", company.uuid);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${otherOps.uuid}`);
      expect((await callHealth(otherCompany.uuid)).isError).toBe(true);
      await notifySlackHealth("rebuild_failed");
      expect(await db.notification.count({
        where: { entityUuid: dm.uuid, action: "external_inbound_rebuild_failed" },
      })).toBe(2);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", `idea:${otherOps.uuid}`);
      expect((await callHealth()).isError).toBe(true);
      await notifySlackHealth("rebuild_failed");
      expect(await db.notification.count({ where: { companyUuid: otherCompany.uuid } })).toBe(0);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", `idea:${dm.uuid}`);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", undefined);
      vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${otherOps.uuid}`);
      expect((await callHealth()).isError).toBe(false);
      await notifySlackHealth("recovered");
      expect(await db.notification.count({
        where: { entityUuid: dm.uuid, action: "external_inbound_recovered" },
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

  it("keeps the exact wording of Slack health notices and errors", async () => {
    const { uuid: companyUuid } = await db.company.create({ data: { name: "Slack health wording" } });
    const project = await db.project.create({ data: { companyUuid, name: "Ops", visibility: "public" } });
    const agent = await db.agent.create({ data: { companyUuid, name: "Health reader" } });
    const ops = await db.idea.create({ data: { companyUuid, projectUuid: project.uuid, createdByUuid: agent.uuid, title: "Ops" } });
    await db.user.create({ data: { companyUuid, oidcSub: "wording", workspaceAdmin: true } });
    const health = async () => {
      const auth = { type: "agent", companyUuid, actorUuid: agent.uuid, agentName: agent.name, roles: [], permissions: [] };
      let run!: (input: object) => Promise<{ content: [{ text: string }] }>;
      registerExternalCommsTools({ registerTool: (name: string, _config: unknown, handler: typeof run) => {
        if (name === "chorus_external_health") run = handler;
      } } as never, auth as never);
      return JSON.parse((await run({})).content[0].text);
    };
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
    const lock = (await acquireExternalConnectionLock("slack", dedicatedClient()))!;
    try {
      expect(await health()).toEqual({ error: "Slack external communications is disabled." });
      vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
      expect(await health()).toEqual({ error: "Slack health is unavailable in this workspace or project." });
      vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${ops.uuid}`);
      expect(await health()).toMatchObject({ provider: "slack", inbound: { state: "starting" }, outbound: { state: "unknown" } });

      const notices: HealthNotice[] = ["unhealthy", "recovered", "rebuild_failed"];
      await lock.publishHealth({ state: "healthy", connected: true, errorCount: 0, lastRebuildAt: undefined, outage: undefined }, notices);
      for (const _ of notices) await flushHealthNotice("slack", () => true);
      const sent = await db.notification.findMany({
        where: { companyUuid }, orderBy: { id: "asc" },
        select: { action: true, message: true, actorType: true, actorUuid: true, actorName: true },
      });
      const actor = { actorType: "system", actorUuid: "external-comms.slack", actorName: "Slack" };
      expect(sent).toEqual([
        { ...actor, action: "external_inbound_unhealthy", message: "Slack inbound is unhealthy." },
        { ...actor, action: "external_inbound_recovered", message: "Slack inbound recovered." },
        { ...actor, action: "external_inbound_rebuild_failed", message: "Slack Socket Mode failed to rebuild three times. Retries are continuing." },
      ]);
      const { requireWorkspace } = await import("../routing");
      await expect(requireWorkspace("slack", "other")).rejects.toThrow(/^Slack external communications is unavailable in this workspace$/);
    } finally {
      vi.unstubAllEnvs();
      await lock.close();
      await db.externalConnectionLock.deleteMany({ where: { provider: "slack" } });
      await db.notification.deleteMany({ where: { companyUuid } });
      await db.idea.deleteMany({ where: { companyUuid } });
      await db.project.deleteMany({ where: { companyUuid } });
      await db.agent.deleteMany({ where: { companyUuid } });
      await db.user.deleteMany({ where: { companyUuid } });
      await db.company.delete({ where: { uuid: companyUuid } });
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
      queue, { user: "UADMIN", open: async () => ({ channel: await provider.openDirectMessage("UADMIN"), after: top }) },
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
    await queue.persist({ channel, ts: live, originalAt: new Date(Number(live) * 1_000),
      user: "UADMIN", directMessage: true, text: live, raw: {} });
    await queue.persist({ channel: "DOTHER", ts: next, originalAt: new Date(Number(next) * 1_000),
      user: "UOTHER", directMessage: true, text: next, raw: {} });
    const workerStartedAt = Date.now();
    const deliver = vi.fn();
    const worker = new InboundWorker(
      queue, { user: "UADMIN", open: async () => ({ channel: await provider.openDirectMessage("UADMIN") }) },
      (query) => provider.readInbound(query), 14 * 24 * 60 * 60 * 1000, () => deliver, () => true,
    );
    worker.setConnected(true);

    await worker.tick();
    expect(deliver.mock.calls.map(([event]) => [event.message.channel, event.message.ts, event.late]))
      .toEqual([[threadChannel, early, true], ["DOTHER", next, false]]);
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
      .toEqual([[threadChannel, early], ["DOTHER", next], [channel, later], [channel, live]]);
  });

  it.each(["retry", "worker restart"])("replays an older recovered receipt before live replies after %s", async (resume) => {
    const { queue, id } = makeQueue();
    const pages = new Map<string, object | Response>();
    const { provider, request } = slack(queue, new TestSocket(), pages);
    const delivered: InboundDelivery[] = [];
    const makeWorker = () => new InboundWorker(
      queue, { user: "UADMIN", open: async () => ({ channel, after: top }) },
      query => provider.readInbound(query),
      14 * 86_400_000, () => async event => { delivered.push(event); }, () => true,
    );
    let worker = makeWorker();
    worker.setConnected(true);
    await worker.tick();
    expect(delivered).toEqual([]);

    await queue.subscribe({ channel: threadChannel, thread: top });
    const key = { provider: id, channel: threadChannel, thread: top };
    await db.externalConversation.update({
      where: { provider_channel_thread: key },
      data: { backfilledThroughTs: next, replayAfterTs: next },
    });
    await queue.persist({ channel: threadChannel, thread: top, ts: live, originalAt: new Date(Number(live) * 1000),
      user: "UOTHER", text: live, directMessage: false, raw: {} });
    pages.set("conversations.replies:", new Response(null, { status: 503 }));
    await worker.tick({ recovered: { channel: threadChannel, thread: top, after: next } });
    expect(delivered).toEqual([]);

    await db.externalConversation.update({
      where: { provider_channel_thread: key }, data: { replayAfterTs: early },
    });
    await queue.drain(async event => { delivered.push(event); }, [], () => true);
    expect(delivered).toEqual([]);
    if (resume === "worker restart") {
      worker = makeWorker();
      worker.setConnected(true);
    }
    pages.set("conversations.replies:", { messages: [message(later, { thread_ts: top })] });
    const retryTime = Date.now() + 16_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(retryTime);
    try {
      if (resume === "worker restart") await worker.tick();
      else await worker.tick({ recovered: { channel: threadChannel, thread: top, after: early } });
    } finally {
      now.mockRestore();
    }

    expect(delivered.map(event => [event.message.ts, event.late])).toEqual([[later, true], [live, false]]);
    const replyReads = request.mock.calls.filter(([url]) => String(url).endsWith("conversations.replies"));
    expect(replyReads.map(([, options]) => new URLSearchParams(String(options?.body)).get("oldest"))).toEqual([next, early]);
    expect(await db.externalConversation.findUnique({
      where: { provider_channel_thread: key },
      select: { backfilledThroughTs: true, replayAfterTs: true },
    })).toEqual({ backfilledThroughTs: next, replayAfterTs: null });
  });

  it("clears a recovered replay bound after Slack definitively reports the root deleted", async () => {
    const { queue, id } = makeQueue();
    const pages = new Map<string, object>([
      ["conversations.replies:", { ok: false, error: "thread_not_found" }],
    ]);
    const { provider } = slack(queue, new TestSocket(), pages);
    await queue.subscribe({ channel: threadChannel, thread: top });
    const key = { provider: id, channel: threadChannel, thread: top };
    await db.externalConversation.update({
      where: { provider_channel_thread: key },
      data: { backfilledThroughTs: later, replayAfterTs: early },
    });
    await queue.persist({ channel: threadChannel, thread: top, ts: live, originalAt: new Date(Number(live) * 1000),
      user: "UOTHER", text: live, directMessage: false, raw: {} });
    const handler = vi.fn();
    const worker = new InboundWorker(
      queue, { user: "UADMIN", open: async () => ({ channel, after: top }) },
      query => provider.readInbound(query), 14 * 86_400_000, () => handler, () => true,
    );
    worker.setConnected(true);
    await worker.tick();

    expect(handler).toHaveBeenCalledOnce();
    expect(await db.externalConversation.findUnique({
      where: { provider_channel_thread: key },
      select: { backfilledThroughTs: true, replayAfterTs: true },
    })).toEqual({ backfilledThroughTs: later, replayAfterTs: null });
  });

  it("keeps the page cursor when a later receipt arrives during rate-limited thread replay", async () => {
    const { queue, id } = makeQueue();
    const pages = new Map<string, object | Response>([
      ["conversations.replies:", {
        messages: [message(later, { thread_ts: top })],
        response_metadata: { next_cursor: "remaining" },
      }],
      ["conversations.replies:remaining", new Response(null, { status: 429, headers: { "Retry-After": "1" } })],
    ]);
    const { provider, request } = slack(queue, new TestSocket(), pages);
    await queue.subscribe({ channel: threadChannel, thread: top });
    await db.externalConversation.update({
      where: { provider_channel_thread: { provider: id, channel: threadChannel, thread: top } },
      data: { replayAfterTs: early },
    });
    await queue.persist({ channel: threadChannel, thread: top, ts: next, originalAt: new Date(Number(next) * 1000),
      user: "UOTHER", text: next, directMessage: false, raw: {} });
    const delivered: InboundDelivery[] = [];
    const worker = new InboundWorker(
      queue, { user: "UADMIN", open: async () => ({ channel, after: top }) },
      query => provider.readInbound(query),
      14 * 86_400_000, () => async event => { delivered.push(event); }, () => true,
    );
    worker.setConnected(true);
    await worker.tick();
    expect(delivered).toEqual([]);

    pages.set("conversations.replies:remaining", { messages: [message(live, { thread_ts: top })] });
    const retryTime = Date.now() + 2_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(retryTime);
    try {
      await worker.tick({ recovered: { channel: threadChannel, thread: top, after: live } });
    } finally {
      now.mockRestore();
    }

    const replies = request.mock.calls.filter(([url]) => String(url).endsWith("conversations.replies"));
    expect(replies.map(([, options]) => new URLSearchParams(String(options?.body)).get("cursor")))
      .toEqual([null, "remaining", "remaining"]);
    expect(delivered.map(event => [event.message.ts, event.late])).toEqual([[later, true], [live, true], [next, false]]);
  });

  it("rolls back a failed delivery and delays its later replies while other threads progress", async () => {
    const { queue, id } = makeQueue();
    for (const [ts, thread] of [[early, top], [later, top], [live, "other"]]) {
      await queue.persist({ channel: threadChannel, thread, ts, originalAt: new Date(Number(ts) * 1000), text: ts, directMessage: false, raw: {} });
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
    const deliver = async ({ message }: InboundDelivery) => { resumed.push(message.ts); };
    await queue.drain(deliver, [], () => true);
    expect(resumed).toEqual([]);

    const realNow = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(realNow + 16_000);
    try {
      await queue.drain(deliver, [], () => true);
      expect(resumed).toEqual([early, later]);
    } finally {
      now.mockRestore();
    }
  });

  it("does not let 50 rate-limited conversations starve an unrelated reply", async () => {
    const { queue } = makeQueue();
    for (let index = 0; index <= 50; index++) {
      const ts = String(Number(top.split(".")[0]) + index) + ".000001";
      await queue.persist({ channel: threadChannel, thread: ts, ts, originalAt: new Date(Number(ts) * 1000),
        text: String(index), directMessage: false, raw: {} });
    }

    const retryAt = Date.now() + 120_000;
    const restarted: string[] = [];
    const deliver = async ({ message }: InboundDelivery) => {
      restarted.push(message.text);
      if (message.text !== "50") throw new ReplayRateLimited(retryAt);
    };
    await queue.drain(deliver, [], () => true);
    expect(restarted).toHaveLength(50);

    restarted.length = 0;
    await queue.drain(deliver, [], () => true);
    expect(restarted).toEqual(["50"]);
  });

  it("only recovers a relay receipt posted by the integration bot", async () => {
    const { queue } = makeQueue();
    const metadata = { event_type: "chorus_post", event_payload: { relayUuid: "queued-job" } };
    const pages = new Map<string, object | Response>([
      ["conversations.history:", {
        messages: [message(early, { user: "UOTHER", bot_id: "BOTHER", metadata })],
        response_metadata: { next_cursor: "next" },
      }],
      ["conversations.history:next", { messages: [message(later, { user: undefined, bot_id: "BBOT", metadata })] }],
    ]);
    const { provider } = slack(queue, new TestSocket(), pages);
    const request = { channel, sendId: "queued-job", after: top };
    await expect(provider.findRelayedMessage(request)).resolves.toEqual({ channel, ts: later });
    pages.set("conversations.history:next", { messages: [] });
    await expect(provider.findRelayedMessage(request)).resolves.toBeUndefined();
  });

  it("uses routing metadata only from a root authored by the integration bot", async () => {
    const { queue } = makeQueue();
    const payload = { agentUuid: "agent", entityType: "task", entityUuid: "entity" };
    const metadata = { event_type: "chorus_post", event_payload: payload };
    const pages = new Map<string, object | Response>([
      ["conversations.replies:", { messages: [message(top, { user: undefined, bot_id: "BOTHER", metadata })] }],
    ]);
    const { provider } = slack(queue, new TestSocket(), pages);
    const request = { channel, thread: top };
    await expect(provider.ownThreadRoute(request)).resolves.toBeUndefined();

    pages.set("conversations.replies:", { messages: [message(top, { user: undefined, bot_id: "BBOT", metadata })] });
    await expect(provider.ownThreadRoute(request)).resolves.toEqual(payload);
  });

  it("distinguishes a permanently missing Slack root from a retryable Slack API error", async () => {
    const { queue } = makeQueue();
    const pages = new Map<string, object | Response>([
      ["conversations.replies:", { ok: false, error: "thread_not_found" }],
    ]);
    const { provider } = slack(queue, new TestSocket(), pages);
    const request = { channel: threadChannel, thread: top };
    await expect(provider.ownThreadRoute(request)).resolves.toBeUndefined();
    pages.set("conversations.replies:", new Response(null, { status: 503 }));
    await expect(provider.ownThreadRoute(request)).rejects.toThrow();
  });
});
