// Waking and dismissing stopped agents from the Pending list, on a real database. The daemon is played by its reports.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localDate } from "@/lib/digest-time";
import type { ControlEvent } from "@/lib/event-bus";
import type { ExternalChannelProvider, SendRequest } from "@/services/external-comms/provider";
import { slackPlatform } from "@/services/external-comms/providers/slack/platform";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import en from "../../../messages/en.json";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { countLockWaits, createWorld, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `pending-wake-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "pending_wake", APP), overlaps: true }] : []),
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LIMIT = { kind: "execution", source: "claude", message: "You've hit your limit" };
const text = (key: string | null | undefined) => key?.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en);

describe.each(backends)("wake and dismiss on $name", { timeout: 20_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let agent: AgentAuthContext;
  let ideaUuid: string;
  let taskUuid: string;
  let connectionUuid: string;
  let commands: ControlEvent[];
  let pending: typeof import("../pending-actions.service");
  let wakes: typeof import("../pending-wake.service");
  let sessions: typeof import("../daemon-session.service");
  let executions: typeof import("../daemon-execution.service");
  let bus: typeof import("@/lib/event-bus");
  let actions: typeof import("@/app/(dashboard)/pending/actions");
  let now: number;

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    backend = start();
    ({ db } = await backend);
    state.db = db;
    [pending, wakes, sessions, executions, bus, actions] = await Promise.all([
      import("../pending-actions.service"), import("../pending-wake.service"), import("../daemon-session.service"),
      import("../daemon-execution.service"), import("@/lib/event-bus"), import("@/app/(dashboard)/pending/actions"),
    ]);
  }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  beforeEach(async () => {
    now = Date.now();
    // Each test polls every decision of the database.
    await db.pendingStopDecision.deleteMany({});
    w = await createWorld(db);
    state.auth = w.person;
    agent = await w.newAgent("Riker", ["developer_agent"]);
    ideaUuid = await w.newIdea();
    taskUuid = await newTask();
    commands = [];
    connectionUuid = await newConnection();
  });
  afterEach(() => { bus.eventBus.removeAllListeners(); vi.restoreAllMocks(); });

  const ago = (ms: number) => new Date(now - ms);
  /** The company's first user administers every project that has no admin, so another person becomes one. */
  const setRole = async (role: "admin" | "viewer") => {
    const other = { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid };
    if (!await db.projectMember.count({ where: other })) await db.projectMember.create({ data: { ...other, role: "admin" } });
    await db.projectMember.updateMany({ where: { projectUuid: w.projectUuid, userUuid: w.person.actorUuid }, data: { role } });
  };
  const newTask = async (data: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "in_progress", createdByUuid: w.person.actorUuid, ...data,
  } })).uuid;
  /** Online for a day, unless told otherwise. */
  const newConnection = async (data: Partial<Prisma.DaemonConnectionUncheckedCreateInput> = {}) => {
    const { uuid } = await db.daemonConnection.create({ data: {
      companyUuid: w.companyUuid, agentUuid: agent.actorUuid, clientType: "claude_code", host: "box", cwd: `/${randomUUID()}`,
      startedAt: ago(DAY), connectedAt: ago(DAY), lastSeenAt: new Date(now + 30 * DAY), ...data,
    } });
    bus.eventBus.on(bus.controlEventName(uuid), (event) => commands.push(event));
    return uuid;
  };
  const setConnection = (data: Prisma.DaemonConnectionUncheckedUpdateInput) => db.daemonConnection.update({ where: { uuid: connectionUuid }, data });
  /** The handle of the stream that is connected now. */
  const currentStream = () => db.daemonConnection.findUniqueOrThrow({ where: { uuid: connectionUuid }, select: { uuid: true, connectedAt: true } });
  /** The cleanup of a stream that closed: the current one, or an earlier one. */
  const streamEnds = async (stream?: Awaited<ReturnType<typeof currentStream>>) =>
    executions.reconcileOffline(w.companyUuid, stream ?? await currentStream());
  const goOffline = () => setConnection({ status: "offline", lastSeenAt: ago(0) });
  const goOnline = () => setConnection({ status: "online", lastSeenAt: new Date(now + 30 * DAY) });
  const newSession = async (sessionId: string, data: Partial<Prisma.DaemonSessionUncheckedCreateInput> = {}) => (await db.daemonSession.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId, directIdeaUuid: ideaUuid, originConnectionUuid: connectionUuid, ...data,
  } })).uuid;
  const newRun = async (data: Partial<Prisma.DaemonExecutionUncheckedCreateInput> = {}) => (await db.daemonExecution.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, connectionUuid, entityType: "task", entityUuid: taskUuid, directIdeaUuid: ideaUuid,
    sessionId: `task:${taskUuid}`, status: "interrupted", interruptedReason: "crash", startedAt: ago(2 * HOUR), updatedAt: ago(HOUR), ...data,
  } })).uuid;
  const newTurn = async (sessionUuid: string, data: Partial<Prisma.DaemonSessionTurnUncheckedCreateInput> = {}) => (await db.daemonSessionTurn.create({ data: {
    sessionUuid, seq: 1, trigger: "mentioned", status: "interrupted", interruptedReason: "crash", wakeError: LIMIT,
    createdAt: ago(3 * HOUR), startedAt: ago(2 * HOUR), endedAt: ago(HOUR), ...data,
  } })).uuid;
  /** A stopped conversation: the key of its item, and its session. */
  const interrupted = async (over: { run?: Parameters<typeof newRun>[0]; session?: Parameters<typeof newSession>[1]; sessionId?: string } = {}) => {
    const sessionUuid = await newSession(over.sessionId ?? `task:${taskUuid}`, over.session);
    const runUuid = await newRun(over.run);
    return { key: `exec_interrupted:${runUuid}`, runUuid, sessionUuid };
  };
  const failed = async (sessionId = `task:${taskUuid}`, session: Parameters<typeof newSession>[1] = {}) => {
    const sessionUuid = await newSession(sessionId, session);
    return { key: `exec_failed_turn:${await newTurn(sessionUuid)}`, sessionUuid };
  };
  const newLimit = (window: string, over: Partial<Prisma.AgentPlanLimitSampleUncheckedCreateInput> = {}) => db.agentPlanLimitSample.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, credentialKey: "Riker:daemon", credentialKind: "daemon", source: "claude_code",
    window, usedPercent: 100, resetsAt: new Date(now + HOUR), status: "rejected", observedAt: ago(HOUR), ...over,
  } });

  const list = (at = now) => pending.buildPendingItems(w.person, { now: at });
  const item = async (key: string, at = now) => (await list(at)).find((entry) => entry.key === key);
  const version = async (key: string) => (await pending.findPendingStop(w.person, key, new Date(now)))!.item.version;
  const wake = async (key: string, at = now, auth: UserAuthContext = w.person) => wakes.requestStopWake(auth, key, await version(key), new Date(at));
  const poll = (at = now) => wakes.pollStopWakes(new Date(at));
  const decision = (key: string) => db.pendingStopDecision.findFirstOrThrow({ where: { itemKey: key }, orderBy: { createdAt: "desc" } });
  const resumeTurns = (sessionUuid: string) => db.daemonSessionTurn.findMany({ where: { sessionUuid, trigger: "resume" }, orderBy: { seq: "asc" } });
  const report = (status: "running" | "ended" | "interrupted", over: Partial<Parameters<typeof sessions.advanceTurnForWake>[0]> = {}) =>
    sessions.advanceTurnForWake({
      companyUuid: w.companyUuid, agentUuid: agent.actorUuid, connectionUuid, sessionId: `task:${taskUuid}`,
      entityType: "task", entityUuid: taskUuid, status, ...over,
    });
  const snapshot = (runs: Parameters<typeof executions.reconcileSnapshot>[3]) =>
    executions.reconcileSnapshot(w.companyUuid, agent.actorUuid, connectionUuid, runs);
  const taskRun = (status: "running" | "queued", startedAt: Date | null = null) =>
    ({ entityType: "task" as const, entityUuid: taskUuid, sessionId: `task:${taskUuid}`, directIdeaUuid: ideaUuid, status, startedAt });
  const counted = async (at = now) => pending.countPendingItems(await list(at)).total;

  describe("sending", () => {
    it("continues an interrupted run in its own conversation, with a turn for its reports", async () => {
      const { key, runUuid, sessionUuid } = await interrupted({ session: { runtimeCwd: "/work" } });
      expect(await item(key)).toMatchObject({ actions: ["wake", "open_session", "open", "dismiss"], wake: { state: null, unavailableReason: null } });
      expect(await wake(key)).toMatchObject({ ok: true, wake: { state: "sent" } });
      expect(commands).toEqual([expect.objectContaining({
        command: "resume", entityType: "task", entityUuid: taskUuid, sessionId: `task:${taskUuid}`, resumeReason: "crash", runtimeCwd: "/work",
      })]);
      const [turn] = await resumeTurns(sessionUuid);
      expect(turn).toMatchObject({ status: "pending", executionUuid: runUuid, uuid: (await decision(key)).resumeTurnUuid });
      expect(await list()).toEqual([]);
      expect(await report("running")).toMatchObject({ ok: true, turn: { uuid: turn.uuid } });
      await poll();
      expect((await decision(key)).wakeState).toBe("started");
    });

    it.each([
      ["task", () => `task:${taskUuid}`, () => ({ entityType: "task", entityUuid: taskUuid, sessionId: `task:${taskUuid}` })],
      ["review", () => `review:task:${taskUuid}`, () => ({ entityType: "task", entityUuid: taskUuid, sessionId: `review:task:${taskUuid}` })],
      ["idea", () => ideaUuid, () => ({ entityType: "idea", entityUuid: ideaUuid, sessionId: "" })],
    ])("continues a failed %s conversation with the resume command", async (_kind, sessionId, command) => {
      const { key, sessionUuid } = await failed(sessionId());
      expect(await wake(key)).toMatchObject({ ok: true, wake: { state: "sent" } });
      expect(commands).toEqual([expect.objectContaining({ command: "resume", resumeReason: "crash", ...command() })]);
      expect(await resumeTurns(sessionUuid)).toMatchObject([{ status: "pending", executionUuid: null }]);
      expect(await list()).toEqual([]);
    });

    it("sends one wake when a click and a poll come together", async () => {
      const { key, sessionUuid } = await interrupted();
      await goOffline();
      await wake(key);
      await goOnline();
      const { uuid } = await decision(key);
      const callers = [() => wakes.sendStopWake(uuid, new Date(now)), () => poll(), () => wakes.sendStopWake(uuid, new Date(now))];
      let sent: Promise<unknown>[] = [];
      if (overlaps) {
        await db.$transaction(async (tx) => {
          await tx.$queryRawUnsafe(`SELECT 1 FROM "PendingStopDecision" WHERE "uuid" = $1 FOR UPDATE`, uuid);
          sent = callers.map((call) => call());
          await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(3), { timeout: 4_000, interval: 10 });
        }, { timeout: 10_000 });
      } else sent = callers.map((call) => call());
      await Promise.all(sent);
      expect(commands).toHaveLength(1);
      expect(await resumeTurns(sessionUuid)).toHaveLength(1);
      expect((await decision(key)).wakeState).toBe("sent");
    });

    it("sends one wake for two clicks", async () => {
      const { key } = await interrupted();
      const seen = await version(key);
      const click = () => wakes.requestStopWake(w.person, key, seen, new Date(now));
      const results = await Promise.all([click(), click()]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(commands).toHaveLength(1);
    });

    it("waits for an offline agent, and sends when it is back", async () => {
      const { key } = await interrupted();
      await goOffline();
      expect(await wake(key)).toMatchObject({ ok: true, wake: { state: "waiting", wakeAt: null } });
      expect(await item(key)).toMatchObject({ actions: ["cancel_wake", "open_session", "open", "dismiss"], wake: { state: "waiting" } });
      await poll();
      expect(commands).toEqual([]);
      await goOnline();
      expect(await item(key)).toBeUndefined();
      await poll();
      expect(commands).toHaveLength(1);
    });

    it("sends nothing when the agent continued or the item was given away while the wake waited", async () => {
      const { key } = await interrupted();
      const other = await failed(ideaUuid);
      const third = await newTask();
      const given = await interrupted({ sessionId: `task:${third}`, run: { entityUuid: third, sessionId: `task:${third}` } });
      await goOffline();
      for (const stop of [key, other.key, given.key]) await wake(stop);
      await newRun({ connectionUuid: randomUUID(), status: "ended", interruptedReason: null, startedAt: ago(MINUTE), updatedAt: ago(0) });
      await db.task.update({ where: { uuid: third }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid, assignedAt: ago(MINUTE) } });
      await goOnline();
      await poll();
      expect(commands).toEqual([]);
      for (const stop of [key, other.key, given.key]) expect((await decision(stop)).wakeState).toBe("cancelled");
    });

    it("sends nothing when the person has lost edit access or their account", async () => {
      const { key } = await interrupted();
      for (const lose of [
        () => setRole("viewer"),
        () => db.user.update({ where: { uuid: w.person.actorUuid }, data: { status: "disabled" } }),
      ]) {
        await setRole("admin");
        await goOffline();
        await wake(key);
        await goOnline();
        await lose();
        await poll();
        expect((await decision(key)).wakeState).toBe("cancelled");
      }
      expect(commands).toEqual([]);
    });

    it.each([
      ["message", "Another message is still waiting in this conversation."],
      ["terminal", "The conversation is open in a terminal."],
    ])("waits up to 1 hour for a conversation held by a %s", async (kind, reason) => {
      const { key, sessionUuid } = await interrupted();
      if (kind === "message") await newTurn(sessionUuid, { status: "pending", interruptedReason: null, wakeError: undefined, startedAt: null, endedAt: null });
      else await db.daemonSession.update({ where: { uuid: sessionUuid }, data: { cliLeaseHolder: "cli", cliLeaseExpiresAt: new Date(now + DAY) } });
      expect(await wake(key)).toMatchObject({ ok: true, wake: { state: "waiting" } });
      await poll(now + 59 * MINUTE);
      expect((await decision(key)).wakeState).toBe("waiting");
      await poll(now + HOUR);
      expect(commands).toEqual([]);
      expect(text((await item(key))?.wake?.error)).toBe(reason);
      // The hour counts from when the agent was first held up, not from the click.
      if (kind === "message") await db.daemonSessionTurn.updateMany({ where: { sessionUuid, status: "pending" }, data: { status: "merged" } });
      else await db.daemonSession.update({ where: { uuid: sessionUuid }, data: { cliLeaseHolder: null } });
      expect(await wake(key)).toMatchObject({ wake: { state: "sent" } });
    });

    it.each(["offline", "dismissed"])("doesn't count the time it was %s into that hour", async (kind) => {
      const { key, sessionUuid } = await interrupted();
      await newTurn(sessionUuid, { status: "pending", interruptedReason: null, wakeError: undefined, startedAt: null, endedAt: null });
      const seen = await version(key);
      await wake(key);
      expect((await decision(key)).blockedSince).not.toBeNull();
      if (kind === "offline") { await goOffline(); await poll(now + MINUTE); await goOnline(); }
      else { await wakes.dismissStop(w.person, key, seen); await wakes.undoDismissStop(w.person, key, seen); }
      await poll(now + 3 * HOUR);
      expect(await decision(key)).toMatchObject({ wakeState: "waiting", blockedSince: new Date(now + 3 * HOUR) });
    });

    it("sends a second wake in the same conversation only after the first has its turn", async () => {
      const second = await newTask();
      const a = await interrupted({ sessionId: ideaUuid, run: { sessionId: "" } });
      const b = `exec_interrupted:${await newRun({ sessionId: "", entityUuid: second })}`;
      await wake(a.key);
      expect(await wake(b)).toMatchObject({ wake: { state: "waiting" } });
      await report("running", { sessionId: ideaUuid });
      await poll();
      expect(commands.map((command) => command.entityUuid)).toEqual([taskUuid, second]);
      expect((await decision(a.key)).wakeState).toBe("started");
    });

    describe.each([
      ["a failed wake", () => failed()],
      ["an interrupted run", () => interrupted()],
    ] as const)("two kept wakes of one agent in one idea: %s in a task conversation, and a failed wake in the idea conversation", (kind, taskStop) => {
      const both = async (first: "task" | "idea") => {
        const stops = { task: await taskStop(), idea: await failed(ideaUuid) };
        const { resetsAt } = await newLimit("five_hour");
        await wake(stops[first].key);
        await wake(stops[first === "task" ? "idea" : "task"].key, now + 1);
        return { stops, due: resetsAt!.getTime() + 2 * MINUTE };
      };

      it.each(["task", "idea"] as const)("sends both at the reset when the wake of the %s conversation goes first", async (first) => {
        const { stops, due } = await both(first);
        await poll(due);
        expect(commands.map((command) => command.entityType)).toEqual(first === "task" ? ["task", "idea"] : ["idea", "task"]);
        for (const stop of [stops.task, stops.idea]) {
          expect((await decision(stop.key)).wakeState).toBe("sent");
          expect(await resumeTurns(stop.sessionUuid)).toMatchObject([{ status: "pending" }]);
        }
        expect(await list(due)).toEqual([]);
      });

      it("cancels the idea's wake once the turn of the task's wake has started, not before", async () => {
        const { stops, due } = await both("task");
        await db.pendingStopDecision.update({ where: { uuid: (await decision(stops.idea.key)).uuid }, data: { wakeAt: new Date(due + MINUTE) } });
        await poll(due);
        expect(commands.map((command) => command.entityType)).toEqual(["task"]);
        const idea = () => pending.findPendingStop(w.person, stops.idea.key, new Date(due));
        // Not started yet: the idea's item is still there for its own wake.
        expect(await idea()).not.toBeNull();
        if (kind === "an interrupted run") {
          // The daemon has the woken run in its queue: still not started.
          await snapshot([taskRun("queued")]);
          expect(await db.daemonExecution.findFirstOrThrow({ where: { entityUuid: taskUuid } })).toMatchObject({ status: "queued" });
          expect(await idea()).not.toBeNull();
        }
        await report("running");
        expect(await idea()).toBeNull();
        await poll(due + MINUTE);
        expect(commands).toHaveLength(1);
        expect((await decision(stops.idea.key)).wakeState).toBe("cancelled");
      });
    });

    it.each([["with", true], ["without", false]] as const)("never brings back the failed turn of a woken run of the idea conversation, %s a stored link to the run", async (_, linked) => {
      const idea = { entityType: "idea", entityUuid: ideaUuid, sessionId: "" };
      const { key, runUuid, sessionUuid } = await interrupted({ sessionId: ideaUuid, run: idea });
      const turn = `exec_failed_turn:${await newTurn(sessionUuid, linked ? { executionUuid: runUuid } : {})}`;
      const shown = async () => ({ keys: (await list()).map((entry) => entry.key), turn: await pending.findPendingStop(w.person, turn, new Date(now)) });
      // The run stands for the stop.
      expect(await shown()).toEqual({ keys: [key], turn: null });
      expect(await wake(key)).toMatchObject({ wake: { state: "sent" } });
      expect(await resumeTurns(sessionUuid)).toMatchObject([{ status: "pending", startedAt: null, executionUuid: runUuid }]);
      expect(await shown()).toEqual({ keys: [], turn: null });
      await snapshot([{ ...idea, entityType: "idea" as const, directIdeaUuid: ideaUuid, status: "queued", startedAt: null }]);
      expect(await shown()).toEqual({ keys: [], turn: null });
    });

    it("sends at most 20 per poll, and never lets blocked wakes fill it", async () => {
      await goOffline();
      const keys: string[] = [];
      for (let i = 0; i < 22; i += 1) {
        const entityUuid = await newTask();
        const { key } = await interrupted({ sessionId: `task:${entityUuid}`, run: { entityUuid, sessionId: `task:${entityUuid}` } });
        await wake(key, now + i);
        keys.push(key);
      }
      await db.pendingStopDecision.updateMany({ where: { itemKey: { in: keys.slice(0, 3) } }, data: { blockedSince: ago(0) } });
      await goOnline();
      await poll(now + MINUTE);
      expect(commands).toHaveLength(20);
      expect((await db.pendingStopDecision.findMany({ where: { wakeState: "waiting" } })).map((row) => row.itemKey).sort()).toEqual(keys.slice(1, 3).sort());
    });
  });

  describe("at the plan limit", () => {
    it("waits for the reset, then sends", async () => {
      const { key } = await interrupted();
      const { resetsAt } = await newLimit("five_hour");
      expect((await item(key))?.wake?.limitResetsAt).toBe(resetsAt!.toISOString());
      const wakeAt = new Date(resetsAt!.getTime() + 2 * MINUTE);
      expect(await wake(key)).toEqual({
        ok: true, wake: { state: "waiting", wakeAt: wakeAt.toISOString(), limitResetsAt: resetsAt!.toISOString(), error: null },
      });
      expect(await list()).toEqual([]);
      await poll(wakeAt.getTime() - 1);
      expect(commands).toEqual([]);
      await poll(wakeAt.getTime());
      expect(commands).toHaveLength(1);
    });

    it("waits again when the reset moved", async () => {
      const { key } = await interrupted();
      await newLimit("five_hour");
      await wake(key);
      await newLimit("five_hour", { resetsAt: new Date(now + 3 * HOUR), observedAt: ago(0) });
      await poll(now + HOUR + 2 * MINUTE);
      expect(commands).toEqual([]);
      expect(await decision(key)).toMatchObject({ wakeState: "waiting", wakeAt: new Date(now + 3 * HOUR + 2 * MINUTE) });
    });

    it("returns the reset it waits for, also when the reset moved after the list was loaded", async () => {
      const { key } = await interrupted();
      await newLimit("five_hour");
      const loaded = await item(key);
      const moved = new Date(now + 3 * HOUR);
      await newLimit("five_hour", { resetsAt: moved, observedAt: ago(0) });
      const result = await actions.wakeFromPending(key, loaded!.version);
      expect(result).toMatchObject({ success: true, wake: { state: "waiting", limitResetsAt: moved.toISOString() } });
      expect(loaded!.wake!.limitResetsAt).not.toBe(moved.toISOString());
      // The wake itself goes 2 minutes later.
      expect((await decision(key)).wakeAt).toEqual(new Date(moved.getTime() + 2 * MINUTE));
    });

    it("returns no reset for a wake that is sent, or waits for an offline agent", async () => {
      const { key } = await interrupted();
      expect(await wake(key)).toMatchObject({ wake: { state: "sent", wakeAt: null, limitResetsAt: null } });
      const second = await newTask();
      const other = await interrupted({ sessionId: `task:${second}`, run: { entityUuid: second, sessionId: `task:${second}` } });
      await goOffline();
      expect(await wake(other.key)).toMatchObject({ wake: { state: "waiting", wakeAt: null, limitResetsAt: null } });
    });

    it("knows a weekly limit from a reading older than 24 hours, and the later of two windows", async () => {
      const { key } = await interrupted();
      await newLimit("five_hour");
      const { resetsAt } = await newLimit("seven_day", { status: null, resetsAt: new Date(now + 2 * DAY), observedAt: ago(3 * DAY) });
      expect((await item(key))?.wake?.limitResetsAt).toBe(resetsAt!.toISOString());
    });

    it("uses the account the run uses, not a newer reading of another one", async () => {
      const { key } = await interrupted();
      const { resetsAt } = await newLimit("five_hour");
      await newLimit("five_hour", { credentialKind: "seat", credentialKey: "Riker:seat", usedPercent: 3, status: null, observedAt: ago(0) });
      expect((await item(key))?.wake?.limitResetsAt).toBe(resetsAt!.toISOString());
      await newLimit("five_hour", { usedPercent: 3, status: "allowed", observedAt: ago(MINUTE) });
      await newLimit("five_hour", { credentialKind: "seat", credentialKey: "Riker:seat", observedAt: ago(0) });
      expect((await item(key))?.wake?.limitResetsAt).toBeNull();
      await setConnection({ clientType: "codex" });
      await newLimit("five_hour", { credentialKind: "codex", credentialKey: "Riker:codex", source: "codex" });
      expect((await item(key))?.wake?.limitResetsAt).toBe(resetsAt!.toISOString());
    });

    it("shows a due wake with Cancel wake while the agent is offline at the reset", async () => {
      const { key } = await interrupted();
      await newLimit("five_hour");
      await wake(key);
      await setConnection({ lastSeenAt: ago(0) });
      expect(await item(key, now + 2 * HOUR)).toMatchObject({ actions: ["cancel_wake", "open_session", "open", "dismiss"], wake: { state: "waiting" } });
    });
  });

  describe("what the list shows", () => {
    /** The rows of the design's table. */
    const rows: [string, Prisma.PendingStopDecisionUncheckedUpdateInput, { online?: boolean; listed: boolean; counted: boolean }][] = [
      ["dismissed", { dismissedAt: new Date() }, { listed: false, counted: false }],
      ["dismissed with a failed wake", { dismissedAt: new Date(), wakeState: "failed" }, { listed: false, counted: false }],
      ["dismissed with a waiting wake, offline", { dismissedAt: new Date(), wakeState: "waiting" }, { online: false, listed: false, counted: false }],
      ["waiting for a later time", { wakeState: "waiting", wakeAt: new Date(Date.now() + DAY) }, { online: false, listed: false, counted: false }],
      ["waiting, due, offline", { wakeState: "waiting" }, { online: false, listed: true, counted: false }],
      ["waiting, due, online", { wakeState: "waiting" }, { listed: false, counted: false }],
      ["sending", { wakeState: "sending" }, { listed: false, counted: false }],
      ["sent", { wakeState: "sent" }, { listed: false, counted: false }],
      ["started", { wakeState: "started" }, { listed: false, counted: false }],
      ["failed", { wakeState: "failed", lastError: "pending.wakeError.notStarted" }, { listed: true, counted: true }],
      ["cancelled", { wakeState: "cancelled" }, { listed: true, counted: true }],
    ];

    /** The message the person gets, which needs a request from before today. */
    const dailySummary = async () => {
      const { drainUserNotices } = await import("../external-comms/user-notices");
      vi.stubEnv("PENDING_DIGEST_HOUR", "0");
      vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", w.companyUuid);
      const { companyUuid, person: { actorUuid: userUuid } } = w;
      await db.user.update({ where: { uuid: userUuid }, data: { workspaceAdmin: true } });
      await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid, externalUser: `U${randomUUID()}` } });
      await db.approvalRequest.create({ data: {
        companyUuid, targetType: "task", targetUuid: taskUuid, question: "Go?", options: [], createdByUuid: agent.actorUuid,
        addressees: [{ type: "user", uuid: userUuid }], createdAt: ago(2 * DAY),
      } });
      await db.externalUserNotice.create({ data: { provider: "slack", companyUuid, userUuid, kind: "pending_summary", refKey: localDate(new Date()) } });
      const send = vi.fn(async (request: SendRequest) => ({ channel: "D1", ts: String(request.text.length) }));
      await drainUserNotices({
        ...slackPlatform, id: "slack", openDirectMessage: async () => "D1", send,
      } as Partial<ExternalChannelProvider> as ExternalChannelProvider, () => true);
      expect(send).toHaveBeenCalledTimes(1);
      return send.mock.calls[0][0].text;
    };

    it.each(rows)("%s: page, number, project digest and daily summary", async (_name, data, { online = true, listed, counted: counts }) => {
      const { runPendingDigest } = await import("../pending-digest.service");
      const { key } = await interrupted();
      await wakes.dismissStop(w.person, key, await version(key));
      await db.pendingStopDecision.updateMany({ where: { itemKey: key }, data: { dismissedAt: null, ...data } });
      if (!online) await goOffline();

      const { items, counts: totals } = await pending.getPendingActions(w.person);
      expect(items.map((entry) => entry.key)).toEqual(listed ? [key] : []);
      expect(totals).toMatchObject({ total: counts ? 1 : 0, byProject: counts ? { [w.projectUuid]: 1 } : {} });

      await runPendingDigest({ hour: 0, lock: async (fn) => ({ acquired: true, value: await fn() }) });
      const digests = await db.notification.findMany({ where: { recipientUuid: w.person.actorUuid, action: "pending_digest" } });
      expect(digests.map((digest) => digest.message)).toEqual(counts ? [expect.stringContaining("1 item waiting on you")] : []);

      const summary = await dailySummary();
      expect(summary).toContain("1 approval request is waiting for your answer");
      if (counts) expect(summary).toContain("Also waiting: 1 other item\n");
      else expect(summary).not.toContain("Also waiting");
    });

    it("counts only the other items of a project whose digest has a waiting wake", async () => {
      const { buildDigestMessage } = await import("../pending-digest.service");
      const { key } = await interrupted();
      await failed(ideaUuid);
      await goOffline();
      await wake(key);
      const items = await list();
      expect(items).toHaveLength(2);
      expect(await counted()).toBe(1);
      expect(buildDigestMessage("p", items.filter((entry) => !pending.isWaitingForAgent(entry)))).toContain("1 item waiting on you");
    });
  });

  describe("a wake that never started", () => {
    const NOT_STARTED = "The agent did not start within 5 minutes.";

    it.each([
      ["is still running", async () => {}],
      ["was ended by a snapshot", async () => { await snapshot([]); }],
      ["was only queued when the daemon restarted", async () => {
        await snapshot([taskRun("queued")]);
        await streamEnds();
        await setConnection({ startedAt: new Date(now + 2 * MINUTE), connectedAt: new Date(now + 2 * MINUTE) });
      }],
      ["was left queued by a daemon that restarted", async () => {
        await snapshot([taskRun("queued")]);
        await setConnection({ startedAt: new Date(now + 2 * MINUTE), connectedAt: new Date(now + 2 * MINUTE) });
      }],
      ["ran on Hermes", async () => { await setConnection({ clientType: "hermes" }); }],
    ])("comes back once when its run %s", async (_name, happen) => {
      const { key, runUuid, sessionUuid } = await interrupted();
      const before = await db.daemonExecution.findUniqueOrThrow({ where: { uuid: runUuid } });
      await wake(key);
      await happen();
      await poll(now + 4 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
      await poll(now + 5 * MINUTE);
      const back = await item(key);
      expect(back).toMatchObject({ wake: { state: "failed" }, waitingSince: before.updatedAt.toISOString() });
      expect(back!.actions).toContain("wake");
      expect(text(back!.wake!.error)).toBe(NOT_STARTED);
      expect(back!.version).not.toBe(before.updatedAt.toISOString());
      expect(await db.daemonExecution.findUniqueOrThrow({ where: { uuid: runUuid } }))
        .toMatchObject({ status: "interrupted", interruptedReason: "crash", startedAt: before.startedAt });
      expect(await resumeTurns(sessionUuid)).toMatchObject([{ status: "interrupted", interruptedReason: "wake_not_started" }]);
      await poll(now + 6 * MINUTE);
      expect(commands).toHaveLength(1);
      expect(await counted()).toBe(1);
      // The rules still count from the original stop.
      await newRun({ connectionUuid: randomUUID(), status: "ended", interruptedReason: null, startedAt: ago(30 * MINUTE), updatedAt: ago(20 * MINUTE) });
      expect(await item(key)).toBeUndefined();
    });

    it("comes back when it was a failed turn, unchanged", async () => {
      const { key } = await failed();
      const before = await item(key);
      await wake(key);
      await poll(now + 5 * MINUTE);
      const back = await item(key);
      expect(back).toMatchObject({ version: before!.version, wake: { state: "failed" } });
      expect(text(back!.wake!.error)).toBe(NOT_STARTED);
      await poll(now + 6 * MINUTE);
      expect(commands).toHaveLength(1);
    });

    it("comes back after 7 days offline, and a stuck one after 5 minutes", async () => {
      const { key } = await interrupted();
      await goOffline();
      await wake(key);
      await poll(now + 7 * DAY - 1);
      expect((await decision(key)).wakeState).toBe("waiting");
      await poll(now + 7 * DAY);
      expect(text((await item(key))?.wake?.error)).toBe("The agent did not come back online.");

      await db.pendingStopDecision.updateMany({ where: { itemKey: key }, data: { wakeState: "sending", sentAt: ago(0), resumeTurnUuid: randomUUID() } });
      await poll(now + 4 * MINUTE);
      expect(await item(key)).toBeUndefined();
      await poll(now + 5 * MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe(NOT_STARTED);
      expect(commands).toEqual([]);
    });

    it("counts the 7 days from the reset when that is later", async () => {
      const { key } = await interrupted();
      await newLimit("seven_day", { resetsAt: new Date(now + 6 * DAY) });
      await wake(key);
      await setConnection({ status: "offline", lastSeenAt: ago(0) });
      await poll(now + 8 * DAY);
      expect((await decision(key)).wakeState).toBe("waiting");
      await poll(now + 14 * DAY);
      expect((await decision(key)).wakeState).toBe("failed");
    });

    it("comes back with the reason when the command can't be sent", async () => {
      const { key, runUuid } = await interrupted();
      const spy = vi.spyOn(bus.eventBus, "emit").mockImplementation((name) => {
        if (String(name).startsWith("control:")) throw new Error("bus down");
        return true;
      });
      const result = await wake(key);
      spy.mockRestore();
      expect(result).toMatchObject({ ok: true, wake: { state: "failed", error: "pending.wakeError.notSent" } });
      expect((await db.daemonExecution.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("interrupted");
      expect(await item(key)).toMatchObject({ wake: { state: "failed", error: "pending.wakeError.notSent" } });
    });

    it("waits while the agent is busy, however long", async () => {
      const { key } = await interrupted();
      await wake(key);
      await snapshot([taskRun("queued")]);
      await poll(now + 3 * HOUR);
      expect((await decision(key)).wakeState).toBe("sent");
    });

    it.each([
      ["whose session has no stored idea", (): [string, string | null, string | null] => [ideaUuid, null, ideaUuid]],
      ["of a task without an idea", (): [string, string | null, string | null] => [taskUuid, null, null]],
    ])("waits in the queue of a conversation %s", async (_name, make) => {
      const [conversation, sessionIdea, runIdea] = make();
      const { key } = await interrupted({ sessionId: conversation, session: { directIdeaUuid: sessionIdea }, run: { sessionId: "", directIdeaUuid: runIdea } });
      await wake(key);
      await snapshot([{ ...taskRun("queued"), sessionId: "", directIdeaUuid: runIdea }]);
      await poll(now + 6 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
    });

    it("counts as started when the daemon merged it with other work of the conversation", async () => {
      const { key, sessionUuid } = await interrupted();
      await wake(key);
      await snapshot([taskRun("running", new Date(now + 10_000))]);
      await poll(now + MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
      await poll(now + 2 * MINUTE);
      expect((await decision(key)).wakeState).toBe("started");
      expect(await resumeTurns(sessionUuid)).toMatchObject([{ status: "merged" }]);
    });

    /** The stream drops while the wake is queued. The same daemon returns, and its run list does not arrive. */
    const reconnect = async () => {
      await snapshot([taskRun("queued")]);
      await streamEnds();
      await setConnection({ connectedAt: new Date() });
    };

    it("stays out of the list for up to 1 hour when the stream reconnected while it was queued", async () => {
      const { key } = await interrupted();
      await wake(key);
      await reconnect();
      await poll(now + 50 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
      await poll(now + HOUR + MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe("The agent did not start within 1 hour.");
    });

    it("stays out of the list while the stream is down, for up to 1 hour", async () => {
      for (const clean of [true, false]) {
        const entityUuid = await newTask();
        const conversation = { entityUuid, sessionId: `task:${entityUuid}` };
        await goOnline();
        const { key } = await interrupted({ sessionId: conversation.sessionId, run: conversation });
        await wake(key);
        await snapshot([{ ...taskRun("queued"), ...conversation }]);
        // A stream that is cut without an abort ends no rows. Its connection only gets old.
        if (clean) { await streamEnds(); await goOffline(); }
        else await setConnection({ lastSeenAt: ago(0) });
        await poll(now + 50 * MINUTE);
        expect((await decision(key)).wakeState).toBe("sent");
        await poll(now + HOUR + MINUTE);
        expect(text((await item(key))?.wake?.error)).toBe("The agent did not start within 1 hour.");
      }
    });

    it.each(["before", "after"])("stays out of the list when the stream returned %s the wake and the old one ends later", async (order) => {
      const { key, runUuid } = await interrupted();
      const oldStream = await currentStream();
      if (order === "before") await setConnection({ connectedAt: ago(1_000) });
      await wake(key);
      await snapshot([taskRun("queued")]);
      if (order === "after") await setConnection({ connectedAt: new Date() });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await streamEnds(oldStream);
      // The run belongs to the stream that returned, so the end of the old one leaves it queued.
      expect(await db.daemonExecution.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({ status: "queued", streamLostAt: null });
      await poll(now + 6 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
    });

    it.each([
      ["without a disconnect", async () => {}],
      ["after the stream returned", async () => { await streamEnds(); await setConnection({ connectedAt: new Date() }); }],
      ["before the old stream ended", async () => {}, async () => { await streamEnds(); }],
    ])("comes back after 5 minutes when the daemon reported an empty queue %s", async (_, before, after = async () => {}) => {
      const { key } = await interrupted();
      await wake(key);
      await snapshot([taskRun("queued")]);
      await before();
      await snapshot([]);
      await after();
      await poll(now + 4 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
      await poll(now + 5 * MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe(NOT_STARTED);
    });

    it("comes back after 5 minutes when the stream dropped before the daemon had queued it", async () => {
      const { key } = await interrupted();
      await wake(key);
      await streamEnds();
      await setConnection({ connectedAt: new Date() });
      await poll(now + 5 * MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe(NOT_STARTED);
    });

    it("comes back after 5 minutes when only an earlier run was queued during a disconnect", async () => {
      const { key } = await failed();
      await newRun({ status: "ended", interruptedReason: null, startedAt: null, streamLostAt: ago(MINUTE) });
      await wake(key);
      await poll(now + 5 * MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe(NOT_STARTED);
    });

    it("waits behind a run of its conversation that started just after it was sent", async () => {
      const { key, sessionUuid } = await interrupted({ sessionId: ideaUuid, run: { sessionId: "" } });
      await wake(key);
      const queued = { ...taskRun("queued"), sessionId: "" };
      await snapshot([{ ...queued, entityUuid: await newTask(), status: "running", startedAt: new Date(now + 1_000) }, queued]);
      await poll(now + 10 * MINUTE);
      expect((await decision(key)).wakeState).toBe("sent");
      expect(await resumeTurns(sessionUuid)).toMatchObject([{ status: "pending" }]);
    });

    it("comes back earlier when the daemon reports its runs without it", async () => {
      const { key } = await interrupted();
      await wake(key);
      await reconnect();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await snapshot([{ ...taskRun("running", new Date()), entityUuid: await newTask(), sessionId: "" , directIdeaUuid: null }]);
      await poll(now + 6 * MINUTE);
      expect(text((await item(key))?.wake?.error)).toBe(NOT_STARTED);
    });
  });

  describe("a wake that starts after it was closed", () => {
    const closed = async (stop: { key: string }) => { await wake(stop.key); await poll(now + 5 * MINUTE); };

    it.each(["interrupted run", "failed turn"])("uses its own turn again: %s", async (kind) => {
      const stop = kind === "failed turn" ? await failed() : await interrupted();
      await closed(stop);
      expect(await item(stop.key)).toBeDefined();
      const [turn] = await resumeTurns(stop.sessionUuid);
      await snapshot([taskRun("running", new Date())]);
      expect(await report("running")).toMatchObject({ ok: true, turn: { uuid: turn.uuid, status: "running", interruptedReason: null, endedAt: null } });
      expect((await decision(stop.key)).wakeState).toBe("started");
      expect(await list()).toEqual([]);
      await report("interrupted", { turnUuid: turn.uuid, interruptedReason: "crash", wakeError: LIMIT as never });
      expect(await list()).toMatchObject([{ key: `exec_failed_turn:${turn.uuid}`, reasonParams: { errorText: LIMIT.message } }]);
    });

    it("is refused after a restart, for another item, connection or conversation, and in an open terminal", async () => {
      const stop = await failed();
      await closed(stop);
      const elsewhere = await newConnection();
      for (const other of [{ entityUuid: await newTask() }, { connectionUuid: elsewhere }, { sessionId: `review:task:${taskUuid}` }]) {
        expect(await report("running", other)).toMatchObject({ ok: false, reason: "not_found" });
      }
      await db.daemonSession.update({ where: { uuid: stop.sessionUuid }, data: { cliLeaseHolder: "cli", cliLeaseExpiresAt: new Date(Date.now() + HOUR) } });
      expect(await report("running")).toMatchObject({ ok: false });
      await db.daemonSession.update({ where: { uuid: stop.sessionUuid }, data: { cliLeaseHolder: null } });
      await setConnection({ startedAt: new Date() });
      expect(await report("running")).toMatchObject({ ok: false, reason: "not_found" });
      await setConnection({ startedAt: null });
      expect(await report("running")).toMatchObject({ ok: false, reason: "not_found" });
      expect(await resumeTurns(stop.sessionUuid)).toMatchObject([{ status: "interrupted", interruptedReason: "wake_not_started" }]);
      expect((await decision(stop.key)).wakeState).toBe("failed");
    });

    it("leaves a dismissed item dismissed", async () => {
      const stop = await failed();
      await closed(stop);
      await wakes.dismissStop(w.person, stop.key, await version(stop.key));
      expect(await report("running")).toMatchObject({ ok: true });
      expect((await decision(stop.key)).dismissedAt).not.toBeNull();
      expect(await list()).toEqual([]);
    });

    it("gives each run its own turn when Wake was clicked again meanwhile", async () => {
      const stop = await failed();
      await closed(stop);
      await wake(stop.key);
      const [first, second] = await resumeTurns(stop.sessionUuid);
      expect([first.status, second.status]).toEqual(["interrupted", "pending"]);
      // The pending turn comes first, so the late run takes the turn of the second click.
      expect(await report("running")).toMatchObject({ ok: true, turn: { uuid: second.uuid } });
      await report("ended", { turnUuid: second.uuid });
      expect(await report("running")).toMatchObject({ ok: true, turn: { uuid: first.uuid } });
    });
  });

  describe("the turn of a running report in an idea with scoped conversations", () => {
    it("is the wake's turn, not a pending review of the same idea", async () => {
      const review = await newSession(`review:idea:${ideaUuid}`);
      const reviewTurn = await newTurn(review, { status: "pending", interruptedReason: null, wakeError: undefined, startedAt: null, endedAt: null });
      const { key, sessionUuid } = await failed(ideaUuid);
      await wake(key);
      const [turn] = await resumeTurns(sessionUuid);
      const idea = { sessionId: ideaUuid, entityType: "idea", entityUuid: ideaUuid };
      expect(await report("running", idea)).toMatchObject({ ok: true, turn: { uuid: turn.uuid } });
      // With no wake pending, the review is found as before.
      expect(await report("running", idea)).toMatchObject({ ok: true, turn: { uuid: reviewTurn } });
    });

    it("is found for a task run in the idea conversation, by its run", async () => {
      await newSession(`task:${await newTask()}`);
      const { key, sessionUuid } = await interrupted({ sessionId: ideaUuid, run: { sessionId: "" } });
      await wake(key);
      const [turn] = await resumeTurns(sessionUuid);
      expect(await report("running", { sessionId: ideaUuid, entityUuid: await newTask() })).toMatchObject({ ok: false, reason: "not_found" });
      expect(await report("running", { sessionId: ideaUuid })).toMatchObject({ ok: true, turn: { uuid: turn.uuid } });
      // Older daemons end a turn without its uuid.
      expect(await report("ended", { sessionId: ideaUuid })).toMatchObject({ ok: true, turn: { uuid: turn.uuid, status: "ended" } });
    });
  });

  describe("dismissing", () => {
    it("hides one stop; a second stop of the same run shows again", async () => {
      const { key, runUuid } = await interrupted();
      const other = await failed(ideaUuid);
      expect(await actions.dismissFromPending(key, await version(key))).toEqual({ success: true });
      expect((await list()).map((entry) => entry.key)).toEqual([other.key]);
      await db.daemonExecution.update({ where: { uuid: runUuid }, data: { updatedAt: ago(0) } });
      expect((await list()).map((entry) => entry.key).sort()).toEqual([key, other.key].sort());
    });

    it("doesn't let the failed turn of the same stop take its place", async () => {
      const { key, runUuid, sessionUuid } = await interrupted();
      await newTurn(sessionUuid, { executionUuid: runUuid });
      await wakes.dismissStop(w.person, key, await version(key));
      expect(await list()).toEqual([]);
      expect(await pending.buildPendingItems(w.person, { types: ["exec_failed_turn"] })).toEqual([]);
    });

    it("stops a waiting wake, and Undo brings both back", async () => {
      const { key } = await interrupted();
      await goOffline();
      await wake(key);
      const seen = await version(key);
      await actions.dismissFromPending(key, seen);
      await goOnline();
      await poll();
      // A poll that had read the wake before it was dismissed.
      await wakes.sendStopWake((await decision(key)).uuid, new Date(now));
      expect(commands).toEqual([]);
      await goOffline();
      expect(await actions.undoDismissFromPending(key, seen)).toEqual({ success: true });
      expect(await item(key)).toMatchObject({ wake: { state: "waiting" } });
      await goOnline();
      await poll();
      expect(commands).toHaveLength(1);
    });

    it("undoes Wake at reset by cancelling it", async () => {
      const { key } = await interrupted();
      await newLimit("five_hour");
      const seen = await version(key);
      expect(await actions.wakeFromPending(key, seen)).toMatchObject({ success: true, wake: { state: "waiting" } });
      expect(await list()).toEqual([]);
      expect(await actions.cancelWakeFromPending(key, seen)).toEqual({ success: true });
      expect(await item(key)).toMatchObject({ wake: { state: null }, actions: expect.arrayContaining(["wake"]) });
      await poll(now + 2 * HOUR);
      expect(commands).toEqual([]);
    });

    it("hides an offline agent until it was online and goes offline again", async () => {
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: "agent", assigneeUuid: agent.actorUuid, assignedAt: ago(DAY) } });
      await goOffline();
      const key = `agent_offline:${agent.actorUuid}`;
      const shown = await item(key);
      expect(shown).toMatchObject({ actions: ["open", "dismiss"] });
      expect(shown).not.toHaveProperty("wake");
      expect(await actions.dismissFromPending(key, shown!.version)).toEqual({ success: true });
      expect(await list()).toEqual([]);
      await setConnection({ lastSeenAt: new Date(now + MINUTE) });
      expect(await item(key)).toBeDefined();
      expect(await actions.wakeFromPending(key, (await item(key))!.version)).toMatchObject({ success: false, code: "unsupported" });
    });
  });

  describe("who may do what", () => {
    it("refuses other people's items and changed items, and changes nothing", async () => {
      const { key, runUuid } = await interrupted();
      const seen = await version(key);
      const all = [actions.wakeFromPending, actions.cancelWakeFromPending, actions.dismissFromPending, actions.undoDismissFromPending];
      state.auth = w.outsider;
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "admin" } });
      for (const action of all) expect(await action(key, seen)).toEqual({ success: false, code: "stale" });
      state.auth = agent;
      for (const action of all) expect(await action(key, seen)).toEqual({ success: false, code: "unauthorized" });
      state.auth = w.person;
      await db.daemonExecution.update({ where: { uuid: runUuid }, data: { updatedAt: ago(0) } });
      for (const action of all) expect(await action(key, seen)).toEqual({ success: false, code: "stale" });
      expect(await db.pendingStopDecision.count()).toBe(0);
      expect(commands).toEqual([]);
    });

    it("refuses every other type of item", async () => {
      for (const type of pending.PENDING_ITEM_TYPES.filter((name) => !pending.PENDING_TYPE_GROUPS.execution.includes(name))) {
        for (const action of [actions.wakeFromPending, actions.cancelWakeFromPending]) {
          expect(await action(`${type}:${taskUuid}`, new Date(now).toISOString())).toEqual({ success: false, code: "unsupported" });
        }
        // A pull request can be hidden too. This one doesn't exist.
        const code = type === "pull_request_ready" ? "stale" : "unsupported";
        for (const action of [actions.dismissFromPending, actions.undoDismissFromPending]) {
          expect(await action(`${type}:${taskUuid}`, new Date(now).toISOString())).toEqual({ success: false, code });
        }
      }
      expect(await db.pendingStopDecision.count()).toBe(0);
    });

    it("needs edit access to wake, but not to dismiss", async () => {
      const { key } = await interrupted();
      await setRole("viewer");
      const shown = await item(key);
      expect(shown!.actions).toEqual(["open_session", "open", "dismiss"]);
      expect(await actions.wakeFromPending(key, shown!.version)).toEqual({ success: false, code: "forbidden" });
      expect(await actions.dismissFromPending(key, shown!.version)).toEqual({ success: true });
      expect(commands).toEqual([]);
    });

    it.each([
      ["a conversation that can't continue", "This conversation can't be continued.", () => interrupted({ session: { continuable: false } })],
      ["a conversation without a connection", "This conversation can't be continued.", () => failed(undefined, { originConnectionUuid: null })],
      ["a removed connection", "This conversation can't be continued: the connection it ran on was removed.", () => interrupted({ run: { connectionUuid: randomUUID() } })],
      ["a failed turn on Hermes", "Continue it from the session.", async () => { await setConnection({ clientType: "hermes" }); return failed(ideaUuid); }],
      ["a failed task turn on OpenClaw", "Continue it from the session.", async () => { await setConnection({ clientType: "openclaw" }); return failed(); }],
      ["a conversation started in a terminal", "Continue it from the session.", () => failed(randomUUID())],
    ])("offers no wake for %s, and says why", async (_name, reason, make) => {
      const { key } = await make();
      const shown = await item(key);
      expect(shown!.actions).toEqual(["open_session", "open", "dismiss"]);
      expect(text(shown!.wake!.unavailableReason)).toBe(reason);
      expect(await actions.wakeFromPending(key, shown!.version)).toEqual({ success: false, code: "unavailable" });
    });

    it.each([
      ["an interrupted run on Hermes", async () => { await setConnection({ clientType: "hermes" }); return interrupted(); }],
      ["a failed idea turn on OpenClaw", async () => { await setConnection({ clientType: "openclaw" }); return failed(ideaUuid); }],
    ])("offers a wake for %s", async (_name, make) => {
      const { key } = await make();
      expect((await item(key))!.actions).toContain("wake");
    });
  });
});
