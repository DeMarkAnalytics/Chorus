import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { bus, db, getAuthContext } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require("events") as typeof import("events");
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const table = () => ({
    findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(),
  });
  return { bus, db: { daemonConnection: table(), agentInstance: table() }, getAuthContext: vi.fn() };
});
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (uuid: string) => `control:${uuid}` }));
vi.mock("@/lib/auth", () => ({
  getAuthContext: (...args: unknown[]) => getAuthContext(...args),
  isAgent: (ctx: { type: string }) => ctx.type === "agent",
}));
vi.mock("@/services/project-access.service", () => ({
  accessibleProjectUuids: async () => [],
  canActorAccessProject: async () => true,
  membershipPrincipal: () => null,
  resolveEntityProjectUuid: async () => null,
  filterExecutionViewsByAccess: async (_auth: unknown, rows: unknown[]) => rows,
}));
vi.mock("@/services/project-group-access.service", () => ({ accessibleGroupUuids: async () => [], getGroupAccess: async () => ({ group: null }) }));
vi.mock("@/services/project-group-implicit-admin.service", () => ({ firstCompanyUser: async () => null, invalidateImplicitGroupAdminCache: vi.fn() }));
vi.mock("@/services/daemon-execution.service", () => ({
  listVisibleConnectionUuids: async () => [], executionEventName: (uuid: string) => `execution:${uuid}`,
  reconcileOffline: async () => 0, reconcileReplacedProcess: async () => 0, publishExecutionChange: async () => {},
}));
vi.mock("@/services/daemon-session.service", () => ({
  isSessionVisibleToCaller: async () => false, transcriptEventName: (uuid: string) => `transcript:${uuid}`,
  listVisibleRunningSessionActivities: async () => [], SESSION_ACTIVITY_EVENT_NAME: "session_activity",
  reconcileOrphanTurns: async () => 0, canAgentReceiveTurn: async () => true, getWakeRecoveryDelivery: async () => null,
}));
vi.mock("@/services/daemon-cli-session.service", () => ({ bindUnboundCliSessionsForConnection: async () => 0 }));

// The real daemon-connection service runs here, so the assertions are on the rows it writes.
import { GET as events } from "../route";
import { GET as notifications } from "../notifications/route";

const companyUuid = "company";
const connectedAt = new Date("2026-12-24T00:00:00.000Z");
const report = "clientType=claude_code&host=box&cwd=/work&startedAt=2026-12-24T00:00:00.000Z";
const otherProcess = { status: "online", startedAt: new Date("2026-12-23T00:00:00.000Z"), clientType: "claude_code" };
const writes = ["create", "update", "updateMany", "upsert"] as const;
let stops: (() => void)[];

function rowWrites() {
  return [db.daemonConnection, db.agentInstance].flatMap((table) => writes.flatMap((name) => table[name].mock.calls));
}

async function flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); }

async function open(route: typeof events, type: string, query: string) {
  getAuthContext.mockResolvedValue({ type, companyUuid, actorUuid: `${type}-1`, permissions: [] });
  const abort = new AbortController();
  stops.push(() => abort.abort());
  const response = await route(new NextRequest(`http://localhost/api/events?${query}`, { signal: abort.signal }));
  const reader = response.body!.getReader();
  const chunks: string[] = [];
  void (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; chunks.push(new TextDecoder().decode(value)); } })();
  await flush();
  return { status: response.status, text: () => chunks.join(""), abort };
}

beforeEach(() => {
  vi.resetAllMocks();
  bus.removeAllListeners();
  stops = [];
  db.daemonConnection.findMany.mockResolvedValue([]);
  db.daemonConnection.findFirst.mockResolvedValue(null);
  db.daemonConnection.updateMany.mockResolvedValue({ count: 1 });
  for (const name of ["create", "update", "upsert"] as const) {
    db.daemonConnection[name].mockResolvedValue({ uuid: "connection", connectedAt });
    db.agentInstance[name].mockResolvedValue({ uuid: "instance" });
  }
});
afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
});

for (const [label, route] of [["events", events], ["notifications", notifications]] as const) {
  describe(`${label}: daemon registration by actor type`, () => {
    it("registers an agent under its own identity", async () => {
      const stream = await open(route, "agent", report);
      expect(stream.status).toBe(200);
      expect(db.agentInstance.upsert).toHaveBeenCalledTimes(1);
      expect(db.daemonConnection.upsert).toHaveBeenCalledTimes(1);
      expect(db.daemonConnection.upsert.mock.calls[0][0].create).toMatchObject({
        companyUuid, agentUuid: "agent-1", clientType: "claude_code", host: "box", cwd: "/work",
        startedAt: new Date("2026-12-24T00:00:00.000Z"), agentInstanceUuid: "instance",
      });
    });

    it("tells an agent about a live connection from another process", async () => {
      db.daemonConnection.findMany.mockResolvedValue([{ ...otherProcess, lastSeenAt: new Date() }]);
      const stream = await open(route, "agent", report);
      expect(stream.text()).toContain('"type":"connection_conflict"');
      expect(rowWrites()).toEqual([]);
    });

    // Without cwd the service takes its separate find-then-create path.
    it.each(["user", "super_admin"].flatMap((type) => [
      [type, "cwd", report], [type, "no cwd", "clientType=claude_code&host=box"], [type, "other process", report],
    ]))("serves a %s as a browser client (%s)", async (type, name, query) => {
      vi.useFakeTimers();
      if (name === "other process") db.daemonConnection.findMany.mockResolvedValue([{ ...otherProcess, lastSeenAt: new Date() }]);
      const stream = await open(route, type, `${query}&livenessAck=v1&wakeRecoveryProtocol=1`);
      expect(stream.status).toBe(200);
      expect(rowWrites()).toEqual([]);
      expect(stream.text()).toContain(": connected");
      expect(bus.listenerCount(`notification:${type}:${type}-1`)).toBe(1);
      bus.emit(`notification:${type}:${type}-1`, { type: "new_notification", unreadCount: 1 });
      await vi.advanceTimersByTimeAsync(30_000);
      await flush();
      expect(stream.text()).toContain('"unreadCount":1');
      expect(stream.text()).toContain(": heartbeat");
      expect(stream.text()).not.toContain("connection_registered");
      expect(stream.text()).not.toContain("connection_conflict");
      stream.abort.abort();
      await flush();
      expect(rowWrites()).toEqual([]);
    });
  });
}
