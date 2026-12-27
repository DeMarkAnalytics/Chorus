// Two callers at once on every status or lease write that must not overwrite the other one. On PostgreSQL
// (RESEARCH_DATABASE_URL) a row lock makes them overlap; PGlite has one connection, so there they take turns.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalChannelProvider } from "@/services/external-comms/provider";
import { slackPlatform } from "@/services/external-comms/providers/slack/platform";
import type { AuthContext } from "@/types/auth";
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import { countLockWaits, createWorld, lockOf, overlapOnLock, pauseAtQuery, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `conditional-update-race-${process.pid}`;

// A database of its own: the Slack settings and the relay queue are shared by every workspace in a database.
const startPostgres = () => startPostgresDatabase(databaseUrl!, "conditional_update", APP);

const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: startPostgres, overlaps: true }] : []),
];

type Table = "QuestionRound" | "Proposal" | "DesignLink" | "DaemonSession" | "DaemonSessionTurn" | "ExternalAdminRelay" | "ExternalProviderConfig" | "Idea";
const USAGE = { inputTokens: 10, outputTokens: 5, cacheCreationTokens: 0, cacheReadTokens: 0, model: null, source: "test" };
const later = (ms: number) => new Date(Date.now() + ms);

describe.each(backends)("conditional updates on $name", { timeout: 20_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let rival: Promise<unknown> | undefined;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(32, 7).toString("base64"));
  }, 60_000);
  // Waits for a start that ran past the limit of beforeAll, so its database is dropped too.
  afterAll(async () => { vi.unstubAllEnvs(); await (await backend?.catch(() => undefined))?.stop(); }, 60_000);
  beforeEach(async () => { rival = undefined; w = await createWorld(db); });
  afterEach(async () => { vi.restoreAllMocks(); await rival; });

  const waiters = (count: number) => vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(count), { timeout: 4_000, interval: 10 });

  /** Runs the calls so that each has read the row before the first one writes it. They write in the given order. */
  async function together<T>(table: Table, key: string, calls: (() => Promise<T>)[], column = "uuid"): Promise<PromiseSettledResult<T>[]> {
    if (!overlaps) return Promise.allSettled(calls.map((call) => call()));
    const started: Promise<T>[] = [];
    let settled: Promise<PromiseSettledResult<T>[]> | undefined;
    await db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM "${table}" WHERE "${column}" = $1 FOR UPDATE`, key);
      for (const call of calls) {
        started.push(call());
        settled = Promise.allSettled(started);
        await waiters(started.length);
      }
    }, { timeout: 15_000 });
    return settled!;
  }

  /** Another caller's write. It commits only once the code under test waits for the same row. */
  async function rivalWrites(write: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    if (!overlaps) return void await write(db);
    const written = Promise.withResolvers<void>();
    rival = db.$transaction(async (tx) => {
      await write(tx);
      written.resolve();
      await waiters(1);
    }, { timeout: 15_000 });
    await Promise.race([written.promise, rival]);
  }

  const errors = (results: PromiseSettledResult<unknown>[]) => results.flatMap((r) => r.status === "rejected" ? [r.reason] : []);
  const values = <T,>(results: PromiseSettledResult<T>[]) => results.map((r) => { if (r.status === "rejected") throw r.reason; return r.value; });
  const actions = async (targetUuid: string) =>
    (await db.activity.findMany({ where: { targetUuid }, select: { action: true } })).map((a) => a.action);

  it("closes a question round once", async () => {
    const { resolveRound, withdrawRound } = await import("../question-round.service");
    const { companyUuid, projectUuid, person } = w;
    const task = await db.task.create({ data: { companyUuid, projectUuid, title: "Asks", createdByUuid: person.actorUuid } });
    const actor = { type: "user", uuid: person.actorUuid };
    const round = await db.questionRound.create({ data: {
      companyUuid, targetType: "task", targetUuid: task.uuid, roundNumber: 1, status: "answered", createdByType: "user", createdByUuid: actor.uuid,
    } });
    const call = { companyUuid, roundUuid: round.uuid, actor };

    const results = await together("QuestionRound", round.uuid, [() => resolveRound(call), () => withdrawRound(call)]);

    expect(errors(results)).toMatchObject([{ code: "ROUND_CLOSED" }]);
    expect((await db.questionRound.findUniqueOrThrow({ where: { uuid: round.uuid } })).status).toBe("resolved");
    expect(await actions(task.uuid)).toEqual(["questions_resolved"]);
  });

  it("removes a design waiver once, and not after the proposal is submitted", async () => {
    const { removeDesignWaiver } = await import("../design-plugins/design-gate.service");
    const waived = async () => {
      const uuid = await w.newProposal([], { status: "draft" });
      await db.proposal.update({ where: { uuid }, data: { designWaivedAt: new Date(), designWaivedByUuid: w.person.actorUuid, designWaiverReason: "No UI" } });
      return uuid;
    };
    const twice = await waived();
    const undo = () => removeDesignWaiver(w.person, twice);
    expect(errors(await together("Proposal", twice, [undo, undo]))).toMatchObject([{ status: 400 }]);
    expect(await actions(twice)).toEqual(["design_waiver_removed"]);

    const submitted = await waived();
    await rivalWrites((tx) => tx.proposal.update({ where: { uuid: submitted }, data: { status: "pending" } }));
    await expect(removeDesignWaiver(w.person, submitted)).rejects.toMatchObject({ status: 400 });
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: submitted } })).designWaivedAt).not.toBeNull();
  });

  describe("design preview", () => {
    const setup = async () => {
      const { setOwnCredential } = await import("../design-plugins/credential.service");
      const { openSession } = await import("../design-plugins/session.service");
      const { getDesignProvider } = await import("../design-plugins/registry");
      await setOwnCredential({ ...w.person, workspaceAdmin: true } as AuthContext, "fake", { token: "design-token", scope: "write" });
      const { uuid } = await db.designLink.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, providerId: "fake", externalId: "abc", kind: "file", createdByUuid: w.person.actorUuid,
      } });
      return { uuid, provider: getDesignProvider("fake")!, open: () => openSession(w.person, uuid) };
    };

    it("creates one share", async () => {
      const { uuid, provider, open } = await setup();
      const openEmbed = vi.spyOn(provider, "openEmbed");
      const results = values(await together("DesignLink", uuid, [open, open]));
      expect(openEmbed).toHaveBeenCalledTimes(1);
      expect(results).toContainEqual(expect.objectContaining({ embedAvailable: true }));
    });

    it("keeps a newer claim when a late share fails", async () => {
      const { uuid, provider, open } = await setup();
      const newer = { embedGrantClaimedAt: later(60_000) };
      vi.spyOn(provider, "openEmbed").mockImplementationOnce(async () => {
        await rivalWrites((tx) => tx.designLink.update({ where: { uuid }, data: newer }));
        throw new Error("late");
      });
      expect(await open()).toMatchObject({ embedAvailable: false });
      expect(await db.designLink.findUniqueOrThrow({ where: { uuid } })).toMatchObject(newer);
    });

    it("does not store a late share over a newer claim", async () => {
      const { uuid, provider, open } = await setup();
      const newer = { embedGrant: "newer", embedGrantClaimedAt: later(60_000) };
      vi.spyOn(provider, "openEmbed").mockImplementationOnce(async () => {
        await rivalWrites((tx) => tx.designLink.update({ where: { uuid }, data: newer }));
        return { grant: "late", expiresAt: later(86_400_000) };
      });
      const closeEmbed = vi.spyOn(provider, "closeEmbed");
      expect(await open()).toMatchObject({ embedPending: true });
      expect(await db.designLink.findUniqueOrThrow({ where: { uuid } })).toMatchObject(newer);
      expect(closeEmbed).toHaveBeenCalledWith(expect.anything(), expect.anything(), "late");
    });
  });

  describe("Slack inbound queue", () => {
    const provider = "race";
    const message = { provider, channel: "C1", ts: "5.0" };
    afterEach(async () => { await db.externalInboundEvent.deleteMany(); await db.externalConversation.deleteMany(); });

    it("does not retry an event that another worker delivered", async () => {
      const { InboundQueue } = await import("../external-comms/inbound");
      await db.externalInboundEvent.create({ data: { ...message, message: { ...message, user: "U1", text: "Hi" }, originalAt: new Date(5_000) } });
      const lost = async () => {
        // The other worker waits for this delivery to roll back, and commits once the failure is being recorded.
        rival = db.$transaction(async (tx) => {
          await tx.externalInboundEvent.update({ where: { provider_channel_ts: message }, data: { status: "delivered" } });
          if (overlaps) await waiters(1);
        }, { timeout: 15_000, maxWait: 15_000 });
        if (overlaps) await waiters(1);
        throw new Error("The connection lock is gone");
      };
      await new InboundQueue(provider).drain(lost, [], () => true);
      await rival;
      expect(await db.externalInboundEvent.findUniqueOrThrow({ where: { provider_channel_ts: message } }))
        .toMatchObject({ status: "delivered", retryAt: null });
    });

    it("keeps an earlier replay that was requested during the scan", async () => {
      const { InboundQueue } = await import("../external-comms/inbound");
      const key = { provider, channel: "C1", thread: "1.0" };
      await db.externalConversation.create({ data: { ...key, replayAfterTs: "5.0" } });
      const read = async () => {
        await rivalWrites((tx) => tx.externalConversation.update({ where: { provider_channel_thread: key }, data: { replayAfterTs: "2.0" } }));
        return { messages: [] };
      };
      await new InboundQueue(provider).backfill({ channel: "C1", thread: "1.0" }, read, () => true);
      expect((await db.externalConversation.findUniqueOrThrow({ where: { provider_channel_thread: key } })).replayAfterTs).toBe("2.0");
    });
  });

  it.each(["task", "idea"] as const)("keeps the %s that moved to another agent while its old agent is deleted", async (kind) => {
    const { deleteAgent } = await import("../agent.service");
    const [old, next] = [await w.newAgent("Old", ["developer_agent"]), await w.newAgent("Next", ["developer_agent"])];
    const base = {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Work", createdByUuid: w.person.actorUuid,
      assigneeType: "agent", assigneeUuid: old.actorUuid,
    };
    const { uuid } = kind === "task"
      ? await db.task.create({ data: { ...base, status: "assigned" } })
      : await db.idea.create({ data: { ...base, status: "elaborating" } });
    const change = { where: { uuid }, data: { assigneeUuid: next.actorUuid } };
    await rivalWrites((tx) => kind === "task" ? tx.task.update(change) : tx.idea.update(change));

    expect(await deleteAgent(w.person, old.actorUuid)).not.toBeNull();

    const row = kind === "task" ? await db.task.findUniqueOrThrow({ where: { uuid } }) : await db.idea.findUniqueOrThrow({ where: { uuid } });
    expect(row).toMatchObject({ assigneeUuid: next.actorUuid, status: kind === "task" ? "assigned" : "elaborating" });
    expect(await actions(uuid)).toEqual([]);
  });

  it("keeps the approval of an idea that is approved while its agent is deleted", async () => {
    const { deleteAgent } = await import("../agent.service");
    const old = await w.newAgent("Old", ["developer_agent"]);
    const uuid = await w.newIdea();
    await db.idea.update({ where: { uuid }, data: {
      status: "elaborating", elaborationStatus: "validating", assigneeType: "agent", assigneeUuid: old.actorUuid,
    } });
    const approved = { status: "elaborated", elaborationStatus: "resolved" };
    await rivalWrites((tx) => tx.idea.update({ where: { uuid }, data: approved }));
    expect(await deleteAgent(w.person, old.actorUuid)).not.toBeNull();
    expect(await db.idea.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ ...approved, assigneeUuid: null });
  });

  describe("elaboration status of an idea", () => {
    const setup = async () => {
      const uuid = await w.newIdea();
      await db.idea.update({ where: { uuid }, data: { status: "elaborating", elaborationStatus: "pending_answers" } });
      return uuid;
    };
    const status = async (uuid: string) => (await db.idea.findUniqueOrThrow({ where: { uuid } })).elaborationStatus;

    it("stays resolved when the last answer arrives during the approval", async () => {
      const { answerElaboration } = await import("../elaboration.service");
      const ideaUuid = await setup();
      const { companyUuid, person } = w;
      const round = await db.questionRound.create({ data: {
        companyUuid, targetType: "idea", targetUuid: ideaUuid, roundNumber: 1, status: "pending_answers", createdByType: "user", createdByUuid: person.actorUuid,
        questions: { create: { questionId: "q1", text: "Which?", category: "scope", required: true, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] } },
      } });
      await rivalWrites((tx) => tx.idea.update({ where: { uuid: ideaUuid }, data: { elaborationStatus: "resolved" } }));
      await answerElaboration({
        companyUuid, ideaUuid, roundUuid: round.uuid, actorUuid: person.actorUuid, actorType: "user",
        answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
      });
      expect(await status(ideaUuid)).toBe("resolved");
    });

    it("keeps the status of a round that opens during a withdrawal", async () => {
      const { syncIdeaAfterWithdraw } = await import("../elaboration.service");
      const uuid = await setup();
      await db.idea.update({ where: { uuid }, data: { elaborationStatus: "validating" } });
      // On one connection the write cannot fall between the read and the update, so there it comes after both.
      if (overlaps) await rivalWrites((tx) => tx.idea.update({ where: { uuid }, data: { elaborationStatus: "pending_answers" } }));
      await syncIdeaAfterWithdraw(w.companyUuid, uuid);
      expect(await status(uuid)).toBe(overlaps ? "pending_answers" : null);
    });
  });

  it("keeps a round withdrawn that was withdrawn while its idea skips the questions", async () => {
    const { skipElaboration } = await import("../elaboration.service");
    const { companyUuid, person } = w;
    const agent = await w.newAgent("Asker", ["developer_agent"]);
    const ideaUuid = await w.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: {
      status: "elaborating", elaborationStatus: "pending_answers", assigneeType: "agent", assigneeUuid: agent.actorUuid,
    } });
    const { uuid } = await db.questionRound.create({ data: {
      companyUuid, targetType: "idea", targetUuid: ideaUuid, roundNumber: 1, status: "pending_answers", createdByType: "user", createdByUuid: person.actorUuid,
    } });
    await rivalWrites((tx) => tx.questionRound.update({ where: { uuid }, data: { status: "withdrawn" } }));
    await skipElaboration({ companyUuid, ideaUuid, actorUuid: agent.actorUuid, actorType: "agent", reason: "Clear" });
    expect(await db.questionRound.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "withdrawn", resolvedAt: null });
  });

  it("keeps a display name that was saved during a sign-in", async () => {
    const { findOrCreateUserByOidc } = await import("../user.service");
    const { companyUuid, person } = w;
    const user = await db.user.findUniqueOrThrow({ where: { uuid: person.actorUuid } });
    const chosen = { name: "Chosen", nameCustomized: true };
    await rivalWrites((tx) => tx.user.update({ where: { id: user.id }, data: chosen }));
    await findOrCreateUserByOidc({ companyUuid, oidcSub: user.oidcSub!, email: user.email!, name: "Provider" });
    expect(await db.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject(chosen);
  });

  describe("daemon sessions", () => {
    let agentUuid: string;
    let connectionUuid: string;
    let auth: { type: "agent"; companyUuid: string; actorUuid: string };
    beforeEach(async () => {
      const agent = await w.newAgent("Worker", ["developer_agent"]);
      agentUuid = agent.actorUuid;
      auth = { type: "agent", companyUuid: w.companyUuid, actorUuid: agentUuid };
      connectionUuid = await connect();
    });
    const connect = async () => (await db.daemonConnection.create({ data: {
      companyUuid: w.companyUuid, agentUuid, clientType: "claude_code", status: "online", host: "box", cwd: "/repo", lastSeenAt: new Date(),
    } })).uuid;
    const newSession = async (over: Partial<Prisma.DaemonSessionUncheckedCreateInput> = {}) => (await db.daemonSession.create({ data: {
      companyUuid: w.companyUuid, agentUuid, sessionId: randomUUID(), originConnectionUuid: connectionUuid, ...over,
    } }));
    const newTurn = async (sessionUuid: string, over: Partial<Prisma.DaemonSessionTurnUncheckedCreateInput> = {}) => (await db.daemonSessionTurn.create({ data: {
      sessionUuid, seq: 1, trigger: "human_instruction", status: "pending", ...over,
    } })).uuid;
    const leased = () => newSession({ cliLeaseHolder: "cli", cliLeaseExpiresAt: later(60_000), originConnectionUuid: null });
    const sessionRow = (uuid: string) => db.daemonSession.findUniqueOrThrow({ where: { uuid } });
    const turnRow = (uuid: string) => db.daemonSessionTurn.findUniqueOrThrow({ where: { uuid } });

    it("releases a CLI lease once, and a heartbeat behind the release is refused", async () => {
      const { heartbeatCliSession, releaseCliSession, CliLeaseConflictError } = await import("../daemon-cli-session.service");
      const release = (uuid: string) => () => releaseCliSession(auth, uuid, { leaseHolder: "cli", continuable: true });
      const first = await leased();
      expect(errors(await together<unknown>("DaemonSession", first.uuid, [release(first.uuid), release(first.uuid)]))).toEqual([expect.any(CliLeaseConflictError)]);

      const second = await leased();
      const heartbeat = () => heartbeatCliSession(auth, second.uuid, { leaseHolder: "cli" });
      expect(errors(await together<unknown>("DaemonSession", second.uuid, [release(second.uuid), heartbeat]))).toEqual([expect.any(CliLeaseConflictError)]);
      expect(await sessionRow(second.uuid)).toMatchObject({ cliLeaseHolder: null, cliLeaseExpiresAt: null });
    });

    it("binds a CLI session to one connection", async () => {
      const { bindUnboundCliSessionsForConnection } = await import("../daemon-cli-session.service");
      const session = await newSession({ originConnectionUuid: null, cliHost: "box", cliCwd: "/repo" });
      const bind = () => bindUnboundCliSessionsForConnection(w.companyUuid, connectionUuid);
      const bound = values(await together("DaemonSession", session.uuid, [bind, bind]));
      expect(bound.toSorted()).toEqual([0, 1]);
    });

    it("clears an expired lease only if the CLI did not renew it", async () => {
      const { expireCliLeaseAndDrain } = await import("../daemon-session.service");
      const session = await newSession({ cliLeaseHolder: "cli", cliLeaseExpiresAt: later(-1_000) });
      const renewed = later(60_000);
      await rivalWrites((tx) => tx.daemonSession.update({ where: { uuid: session.uuid }, data: { cliLeaseExpiresAt: renewed } }));
      expect(await expireCliLeaseAndDrain(w.companyUuid, session.uuid, "cli")).toBe(false);
      expect(await sessionRow(session.uuid)).toMatchObject({ cliLeaseHolder: "cli", cliLeaseExpiresAt: renewed });
    });

    it("ends a turn once and adds its tokens once", async () => {
      const { advanceTurn } = await import("../daemon-session.service");
      const session = await newSession();
      const turn = await newTurn(session.uuid, { status: "running" });
      const end = () => advanceTurn(turn, "ended", { expectedStatus: "running", usage: USAGE });
      const results = values(await together("DaemonSessionTurn", turn, [end, end]));
      expect(results.map((r) => r.ok).toSorted()).toEqual([false, true]);
      expect((await sessionRow(session.uuid)).totalInputTokens).toBe(10);
    });

    it.each([["with", USAGE], ["without", null]])("ends a CLI turn once %s token usage", async (_label, usage) => {
      const { CLI_SESSION_TRIGGER, endCliTurn } = await import("../daemon-session.service");
      const session = await newSession();
      const turn = await newTurn(session.uuid, { status: "running", trigger: CLI_SESSION_TRIGGER });
      const end = () => endCliTurn(session.uuid, new Date(), usage);
      expect(values(await together("DaemonSessionTurn", turn, [end, end])).flat()).toHaveLength(1);
      expect((await sessionRow(session.uuid)).totalInputTokens).toBe(usage ? 10 : 0);
    });

    it("does not retire a queued turn that has just started", async () => {
      const { retireNotContinuableQueuedTurns } = await import("../daemon-session.service");
      const session = await newSession({ continuable: false });
      const turn = await newTurn(session.uuid);
      await rivalWrites((tx) => tx.daemonSessionTurn.update({ where: { uuid: turn }, data: { status: "running" } }));
      expect(await retireNotContinuableQueuedTurns(w.companyUuid, session.uuid)).toEqual([]);
      expect(await turnRow(turn)).toMatchObject({ status: "running", interruptedReason: null });
    });

    it("does not merge a resume turn that has just started", async () => {
      const { createResumeTurn } = await import("../daemon-session.service");
      const session = await newSession();
      const turn = await newTurn(session.uuid, { trigger: "resume" });
      await rivalWrites((tx) => tx.daemonSessionTurn.update({ where: { uuid: turn }, data: { status: "running" } }));
      await createResumeTurn({ sessionUuid: session.uuid, executionUuid: randomUUID(), resumedFrom: "user" });
      expect((await turnRow(turn)).status).toBe("running");
    });

    it("does not merge a queued wake that was just interrupted", async () => {
      const { advanceTurnForWake } = await import("../daemon-session.service");
      const session = await newSession();
      const first = await newTurn(session.uuid);
      const second = await newTurn(session.uuid, { seq: 2 });
      await rivalWrites((tx) => tx.daemonSessionTurn.update({ where: { uuid: second }, data: { status: "interrupted" } }));
      expect(await advanceTurnForWake({
        companyUuid: w.companyUuid, agentUuid, connectionUuid, sessionId: session.sessionId, status: "running", coalescedCount: 2,
      })).toMatchObject({ ok: true });
      expect([(await turnRow(first)).status, (await turnRow(second)).status]).toEqual(["running", "interrupted"]);
    });

    it("delivers a queued turn once", async () => {
      const { drainQueuedTurns } = await import("../daemon-session.service");
      const { controlEventName, eventBus } = await import("@/lib/event-bus");
      const delivered = vi.fn();
      eventBus.on(controlEventName(connectionUuid), delivered);
      const session = await newSession();
      const turn = await newTurn(session.uuid);
      const drain = () => drainQueuedTurns(w.companyUuid, session.uuid);
      expect(values(await together("DaemonSessionTurn", turn, [drain, drain])).flat()).toEqual([turn]);
      expect(delivered).toHaveBeenCalledTimes(1);
      eventBus.off(controlEventName(connectionUuid), delivered);
    });

    it("keeps the first backend conversation reported for a turn", async () => {
      const { advanceTurnForWake } = await import("../daemon-session.service");
      const session = await newSession();
      const turnUuid = await newTurn(session.uuid, { status: "running" });
      const report = (backendSessionId: string) => () => advanceTurnForWake({
        companyUuid: w.companyUuid, agentUuid, connectionUuid, sessionId: session.sessionId, turnUuid, status: "ended", backendSessionId,
      });
      const results = values(await together("DaemonSessionTurn", turnUuid, [report("first"), report("second")]));
      expect(results).toMatchObject([{ ok: true }, { ok: false, reason: "backend_session_conflict" }]);
      expect((await turnRow(turnUuid)).backendSessionId).toBe("first");
    });
  });

  describe("daemon connections and executions", () => {
    let agentUuid: string;
    beforeEach(async () => { agentUuid = (await w.newAgent("Worker", ["developer_agent"])).actorUuid; });

    it("keeps a connection online that reconnected before its old stream closed", async () => {
      const { markDisconnected } = await import("../daemon-connection.service");
      const connectedAt = later(-60_000);
      const { uuid } = await db.daemonConnection.create({ data: {
        companyUuid: w.companyUuid, agentUuid, clientType: "claude_code", status: "online", host: "box", cwd: "/repo", connectedAt, lastSeenAt: new Date(),
      } });
      await rivalWrites((tx) => tx.daemonConnection.update({ where: { uuid }, data: { connectedAt: new Date() } }));
      await markDisconnected(w.companyUuid, { uuid, connectedAt });
      expect(await db.daemonConnection.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "online", disconnectedAt: null });
    });

    /** An online connection and the handle of its stream. */
    const newStream = async () => {
      const connectedAt = later(-60_000);
      const { uuid } = await db.daemonConnection.create({ data: {
        companyUuid: w.companyUuid, agentUuid, clientType: "claude_code", status: "online", host: "box", cwd: "/repo", connectedAt, lastSeenAt: new Date(),
      } });
      return { uuid, connectedAt };
    };
    const newRun = (connectionUuid: string, status: string) => db.daemonExecution.create({ data: {
      companyUuid: w.companyUuid, agentUuid, connectionUuid, entityType: "task", entityUuid: randomUUID(), status,
    } });
    const runsOf = (connectionUuid: string) => db.daemonExecution.findMany({ where: { connectionUuid }, orderBy: { id: "asc" } });

    it.each(["reconcileOffline", "reconcileSnapshot"] as const)("%s keeps an execution resumable that was just interrupted", async (kind) => {
      const service = await import("../daemon-execution.service");
      const stream = await newStream();
      const { id } = await newRun(stream.uuid, "running");
      const interrupted = { status: "interrupted", interruptedReason: "user" };
      await rivalWrites((tx) => tx.daemonExecution.update({ where: { id }, data: interrupted }));
      const ended = kind === "reconcileOffline"
        ? await service.reconcileOffline(w.companyUuid, stream)
        : await service.reconcileSnapshot(w.companyUuid, agentUuid, stream.uuid, []);
      expect(ended).toBe(0);
      expect(await db.daemonExecution.findUniqueOrThrow({ where: { id } })).toMatchObject(interrupted);
    });

    it("ends the runs of a stream that closed, and only the active ones of its own connection", async () => {
      const { reconcileOffline } = await import("../daemon-execution.service");
      const stream = await newStream();
      const other = randomUUID();
      for (const status of ["running", "queued", "interrupted"]) await newRun(stream.uuid, status);
      await newRun(other, "running");
      expect(await reconcileOffline(w.companyUuid, stream)).toBe(2);
      expect(await runsOf(stream.uuid)).toMatchObject([
        { status: "ended", streamLostAt: expect.any(Date) }, { status: "ended", streamLostAt: expect.any(Date) },
        { status: "interrupted", streamLostAt: null },
      ]);
      expect(await runsOf(other)).toMatchObject([{ status: "running", streamLostAt: null }]);
    });

    // On PostgreSQL the reconnect commits while the cleanup waits for the connection's row.
    it("keeps the runs of a connection that reconnected before its old stream's cleanup", async () => {
      const { reconcileOffline } = await import("../daemon-execution.service");
      const stream = await newStream();
      await newRun(stream.uuid, "running");
      await newRun(stream.uuid, "queued");
      await rivalWrites((tx) => tx.daemonConnection.update({ where: { uuid: stream.uuid }, data: { connectedAt: new Date() } }));
      expect(await reconcileOffline(w.companyUuid, stream)).toBe(0);
      expect(await runsOf(stream.uuid)).toMatchObject([{ status: "running", streamLostAt: null }, { status: "queued", streamLostAt: null }]);
    });

    // The cleanup has checked the stream and holds the connection's row. The daemon reconnects right then
    // and sends its runs: it must wait, or the cleanup would end the runs it has just reported.
    it.runIf(overlaps)("makes a reconnect wait while the cleanup of the closed stream ends its runs", async () => {
      const service = await import("../daemon-execution.service");
      const { registerConnection } = await import("../daemon-connection.service");
      const stream = await newStream();
      const entityUuid = randomUUID();
      await db.daemonExecution.create({ data: {
        companyUuid: w.companyUuid, agentUuid, connectionUuid: stream.uuid, entityType: "task", entityUuid, status: "running",
      } });
      const reconnect = async () => {
        const handle = await registerConnection(w.companyUuid, agentUuid, { clientType: "claude_code", host: "box", cwd: "/repo" });
        await service.reconcileSnapshot(w.companyUuid, agentUuid, stream.uuid, [{ entityType: "task", entityUuid, status: "running" }]);
        return handle;
      };
      const { client, reached, resume } = pauseAtQuery(db, { after: lockOf("DaemonConnection") });
      state.db = client;
      try {
        const cleanup = service.reconcileOffline(w.companyUuid, stream);
        const [ended, reconnected] = await overlapOnLock(() => countLockWaits(db, APP), reached, resume, cleanup, () => { state.db = db; return reconnect(); });
        expect(ended).toEqual({ value: 1 });
        expect(reconnected).toMatchObject({ value: { uuid: stream.uuid } });
      } finally {
        state.db = db;
      }
      expect(await runsOf(stream.uuid)).toMatchObject([{ status: "running", streamLostAt: null }]);
      expect(await db.daemonConnection.findUniqueOrThrow({ where: { uuid: stream.uuid } })).toMatchObject({ status: "online" });
    });
  });

  it("refuses the second of two saves of the same provider settings", async () => {
    const { companyUuid, person } = w;
    await db.externalProviderConfig.create({ data: { provider: "slack", companyUuid, values: {}, secrets: {}, updatedByUuid: person.actorUuid } });
    const auth = { ...person, workspaceAdmin: true } as AuthContext;
    // Saves in one process already take turns, so each call gets its own copy of the module, like two servers.
    const save = async (fields: Record<string, unknown>) => {
      vi.resetModules();
      const { updateProviderConfig } = await import("../external-comms/config/service");
      return () => updateProviderConfig(auth, "slack", { fields });
    };
    const saves = [await save({ watchdogErrorStorm: 7 }), await save({ watchdogShortSessionLimit: 8 })];
    // One connection cannot make both read before either writes, so there the second save simply follows.
    const results = await together("ExternalProviderConfig", "slack", saves, "provider");
    if (overlaps) expect(errors(results)).toMatchObject([{ status: 409 }]);
    expect(results).toContainEqual(expect.objectContaining({ status: "fulfilled" }));
    expect((await db.externalProviderConfig.findUniqueOrThrow({ where: { provider: "slack" } })).values).toMatchObject({ watchdogErrorStorm: 7 });
    await db.externalProviderConfig.delete({ where: { provider: "slack" } });
  });

  describe("Slack relay to an admin", () => {
    let uuid: string;
    let provider: ExternalChannelProvider;
    const send = vi.fn();
    const other = later(600_000);
    const takeOver = () => rivalWrites((tx) => tx.externalAdminRelay.update({ where: { uuid }, data: { nextAttemptAt: other } }));
    const drain = async () => (await import("../external-comms/admin-relay")).drainAdminRelays(provider, () => true);
    const relay = () => db.externalAdminRelay.findUniqueOrThrow({ where: { uuid } });

    beforeEach(async () => {
      const { companyUuid, projectUuid, person } = w;
      vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", companyUuid);
      vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
      await db.user.update({ where: { uuid: person.actorUuid }, data: { workspaceAdmin: true } });
      await db.externalUserIdentity.create({ data: { provider: "slack", companyUuid, userUuid: person.actorUuid, externalUser: "UADMIN" } });
      const agent = await w.newAgent("Bob", ["developer_agent"]);
      const task = await db.task.create({ data: { companyUuid, projectUuid, title: "Relay", createdByUuid: person.actorUuid } });
      const comment = await db.comment.create({ data: {
        companyUuid, targetType: "task", targetUuid: task.uuid, content: "Please look", authorType: "agent", authorUuid: agent.actorUuid,
      } });
      ({ uuid } = await db.externalAdminRelay.create({ data: {
        provider: "slack", companyUuid, commentUuid: comment.uuid, agentUuid: agent.actorUuid, entityType: "task", entityUuid: task.uuid,
        userUuid: person.actorUuid, externalUser: "UADMIN", legacyAlias: false,
      } }));
      send.mockReset().mockResolvedValue({ channel: "D1", ts: "1.1" });
      provider = {
        ...slackPlatform, id: "slack", send, read: async () => ({ messages: [] }), openDirectMessage: async () => "D1",
        permalink: async () => "https://slack.example.test/p1", userDisplayName: async () => "Admin", subscribe: async () => {},
        onInbound: () => () => {}, health: () => ({ connected: true }),
      } as unknown as ExternalChannelProvider;
    });
    afterEach(async () => { await db.externalAdminRelay.deleteMany(); });

    it("sends a message once", async () => {
      const openDirectMessage = vi.spyOn(provider, "openDirectMessage");
      values(await together("ExternalAdminRelay", uuid, [drain, drain]));
      expect(openDirectMessage).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect((await relay()).nextAttemptAt).toBeNull();
    });

    it("does not send after another worker took the job", async () => {
      provider.openDirectMessage = async () => { await takeOver(); return "D1"; };
      await drain();
      expect(send).not.toHaveBeenCalled();
      expect(await relay()).toMatchObject({ nextAttemptAt: other, attemptedAt: null });
    });

    it("leaves the job to the worker that took it during the send", async () => {
      send.mockImplementationOnce(async () => { await takeOver(); return { channel: "D1", ts: "1.1" }; });
      await drain();
      expect((await relay()).nextAttemptAt).toEqual(other);
      expect(await db.externalPost.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("does not reset a job for a deleted thread after another worker took it", async () => {
      const { ExternalThreadUnavailable } = await import("../external-comms/provider");
      await db.externalAdminRelay.update({ where: { uuid }, data: { channel: "D1", thread: "0.9" } });
      send.mockImplementationOnce(async () => { await takeOver(); throw new ExternalThreadUnavailable("D1", "0.9"); });
      await drain();
      expect(await relay()).toMatchObject({ nextAttemptAt: other, thread: "0.9", attemptedAt: expect.any(Date) });
    });

    it.each(["is delivered", "finds its thread deleted"])("keeps the thread of a question asked while a relay %s", async (outcome) => {
      const { ExternalThreadUnavailable } = await import("../external-comms/provider");
      const { provider: id, companyUuid, agentUuid, entityType, entityUuid } = await relay();
      const old = { questionTs: "0.5", lastSentAt: later(-172_800_000) };
      const key = { provider: id, channel: "D1", companyUuid, agentUuid, entityType, entityUuid };
      await db.externalAdminThread.create({ data: { ...key, thread: "0.9", externalUser: "UADMIN", ...old } });
      const where = { provider_channel_companyUuid_agentUuid_entityType_entityUuid: key };
      const deleted = outcome !== "is delivered";
      if (deleted) await db.externalAdminRelay.update({ where: { uuid }, data: { channel: "D1", thread: "0.9" } });
      const question = { thread: "9.9", questionTs: "9.9" };
      send.mockImplementationOnce(async () => {
        await rivalWrites((tx) => tx.externalAdminThread.update({ where, data: question }));
        if (deleted) throw new ExternalThreadUnavailable("D1", "0.9");
        return { channel: "D1", ts: String(Date.now() / 1_000) };
      });
      await drain();
      expect(await db.externalAdminThread.findUniqueOrThrow({ where })).toMatchObject(question);
    });

    it("leaves the retry to the worker that took the job during a failed send", async () => {
      send.mockImplementationOnce(async () => { await takeOver(); throw new Error("timeout"); });
      await drain();
      expect((await relay()).nextAttemptAt).toEqual(other);
    });

    it("keeps the send mark of the worker that took the job during a rejected send", async () => {
      await db.externalAdminRelay.update({ where: { uuid }, data: { channel: "D1", thread: "0.9" } });
      provider.isDefinitiveSendRejection = () => true;
      send.mockImplementationOnce(async () => { await takeOver(); throw new Error("rejected"); });
      await drain();
      expect(await relay()).toMatchObject({ nextAttemptAt: other, attemptedAt: expect.any(Date) });
    });
  });

  it("moves an idea to one project", async () => {
    const { moveIdea } = await import("../idea.service");
    const ideaUuid = await w.newIdea();
    const [a, b] = [await w.newProject("A"), await w.newProject("B")];
    const move = (to: string) => () => moveIdea(w.companyUuid, ideaUuid, to, w.person.actorUuid);
    const results = await together("Idea", ideaUuid, [move(a), move(b)]);
    expect(errors(results)).toMatchObject([{ status: 409 }]);
    expect((await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).projectUuid).toBe(a);
  });
});
