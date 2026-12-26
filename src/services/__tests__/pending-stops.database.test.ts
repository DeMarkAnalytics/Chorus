// When an interrupted run or a failed wake leaves the Pending list, on a real database.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import { WAKE_NOT_STARTED } from "../pending-stops";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const START = Date.now() - 24 * 60 * 60_000;
/** Minutes after the start of the scenario. The stop is at 10. */
const at = (minutes: number) => new Date(START + minutes * 60_000);
const STOP = 10;
const LIMIT = { kind: "execution", source: "claude", message: "You've hit your weekly limit" };

type RunInput = Partial<Prisma.DaemonExecutionUncheckedCreateInput>;
type TurnInput = Partial<Prisma.DaemonSessionTurnUncheckedCreateInput>;

describe("stops in the Pending list", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof startDatabase>> | undefined;
  let service: typeof import("../pending-actions.service");
  let w: World;
  let agent: AgentAuthContext;
  let other: AgentAuthContext;
  let ideaUuid: string;
  let taskUuid: string;
  const connectionUuid = randomUUID();

  beforeAll(async () => {
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
    service = await import("../pending-actions.service");
  }, 60_000);
  afterAll(async () => backend?.stop());
  beforeEach(async () => {
    w = await createWorld(db);
    agent = await w.newAgent("Riker", ["developer_agent"]);
    other = await w.newAgent("Homer", ["developer_agent"]);
    ideaUuid = await w.newIdea();
    taskUuid = await newTask();
  });

  const newTask = async (data: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "in_progress", createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: agent.actorUuid, assignedAt: at(0), ...data,
  } })).uuid;
  const newRun = async (data: RunInput = {}) => (await db.daemonExecution.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, connectionUuid, entityType: "task", entityUuid: taskUuid,
    directIdeaUuid: ideaUuid, status: "interrupted", interruptedReason: "crash", startedAt: at(1), updatedAt: at(STOP), ...data,
  } })).uuid;
  /** The same work on another computer of the agent. */
  const elsewhere = (data: RunInput = {}) => newRun({ connectionUuid: randomUUID(), interruptedReason: null, ...data });
  const newSession = async (sessionId: string, data: Partial<Prisma.DaemonSessionUncheckedCreateInput> = {}) => (await db.daemonSession.create({ data: {
    companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId, directIdeaUuid: ideaUuid, originConnectionUuid: connectionUuid, ...data,
  } })).uuid;
  const newTurn = async (sessionUuid: string, seq = 1, data: TurnInput = {}) => (await db.daemonSessionTurn.create({ data: {
    sessionUuid, seq, trigger: "mentioned", status: "ended", createdAt: at(0), startedAt: at(1), endedAt: at(STOP), ...data,
  } })).uuid;
  const failedTurn = (sessionUuid: string, data: TurnInput = {}, seq = 1) =>
    newTurn(sessionUuid, seq, { status: "interrupted", interruptedReason: "crash", wakeError: LIMIT, ...data });

  const list = (types?: Parameters<typeof service.buildPendingItems>[1]) => service.buildPendingItems(w.person, types);
  const keys = async (options?: Parameters<typeof list>[0]) => (await list(options)).map((item) => item.key).sort();
  const runKey = (uuid: string) => `exec_interrupted:${uuid}`;
  const turnKey = (uuid: string) => `exec_failed_turn:${uuid}`;

  describe("an interrupted run", () => {
    it("leaves when the agent started or queued another run on the item", async () => {
      for (const newer of [
        { status: "running", startedAt: at(12), updatedAt: at(13) },
        { status: "ended", startedAt: at(12), updatedAt: at(13) },
        { status: "queued", startedAt: null, updatedAt: at(12) },
      ]) {
        const task = await newTask();
        await newRun({ entityUuid: task });
        await elsewhere({ entityUuid: task, ...newer });
      }
      expect(await keys()).toEqual([]);
    });

    it("gives way to a newer run that also stopped", async () => {
      await newRun();
      const newer = await elsewhere({ status: "interrupted", interruptedReason: "crash", startedAt: at(12), updatedAt: at(20) });
      expect(await keys()).toEqual([runKey(newer)]);
    });

    it("keeps one item when an agent's clock runs ahead", async () => {
      await newRun({ startedAt: at(12), updatedAt: at(STOP) });
      const later = await elsewhere({ status: "interrupted", startedAt: at(12), updatedAt: at(11) });
      // An earlier stop elsewhere, so the query loads both runs above.
      const earlier = await newRun({ entityUuid: await newTask(), updatedAt: at(5) });
      expect(await keys()).toEqual([runKey(later), runKey(earlier)].sort());
    });

    it("stays beside an older run, whatever updated that one later", async () => {
      const stopped = await newRun();
      await elsewhere({ status: "running", startedAt: at(2), updatedAt: at(30) }); // a snapshot
      await elsewhere({ status: "ended", startedAt: at(3), updatedAt: at(30) }); // a disconnect
      await elsewhere({ status: "ended", startedAt: null, updatedAt: at(30) }); // was only queued
      expect(await keys()).toEqual([runKey(stopped)]);
    });

    it("stays when someone else, or the agent elsewhere, has newer work", async () => {
      const stopped = await newRun();
      const newer = { status: "running", startedAt: at(12), updatedAt: at(13) };
      await elsewhere({ ...newer, agentUuid: other.actorUuid });
      await elsewhere({ ...newer, entityUuid: await newTask() });
      await elsewhere({ ...newer, entityType: "idea", entityUuid: ideaUuid });
      expect(await keys()).toEqual([runKey(stopped)]);
    });

    it("leaves when the task or idea was given away after the stop", async () => {
      const instance = async (agentUuid: string) => (await db.agentInstance.create({ data: {
        companyUuid: w.companyUuid, agentUuid, host: "box", cwd: `/${randomUUID()}`,
      } })).uuid;
      for (const assignee of [
        { assigneeType: "agent", assigneeUuid: other.actorUuid },
        { assigneeType: "user", assigneeUuid: w.person.actorUuid },
        { assigneeType: "agent_instance", assigneeUuid: await instance(other.actorUuid) },
      ]) await newRun({ entityUuid: await newTask({ ...assignee, assignedAt: at(11) }) });
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: other.actorUuid, assignedAt: at(11) } });
      await newRun({ entityType: "idea", entityUuid: ideaUuid });
      expect(await keys()).toEqual([]);

      const own = [
        { assigneeType: "agent_instance", assigneeUuid: await instance(agent.actorUuid), assignedAt: at(11) },
        { assigneeType: "agent_instance", assigneeUuid: randomUUID(), assignedAt: at(11) }, // can't tell whose
        { assigneeType: "agent", assigneeUuid: agent.actorUuid, assignedAt: at(11) },
        { assigneeType: null, assigneeUuid: null, assignedAt: null }, // released, not given to anyone
      ];
      const kept = [];
      for (const assignee of own) kept.push(runKey(await newRun({ entityUuid: await newTask(assignee) })));
      expect(await keys()).toEqual(kept.sort());
    });

    it("stays for a reviewer's crash on a task that was always someone else's", async () => {
      const task = await newTask({ assigneeUuid: other.actorUuid });
      const run = await newRun({ entityUuid: task, sessionId: `review:task:${task}` });
      expect(await keys()).toEqual([runKey(run)]);
    });
  });

  describe("a crash that wrote both an interrupted run and a failed turn", () => {
    it("is one item with the agent's error text", async () => {
      const run = await newRun({ updatedAt: at(STOP + 0.1) });
      await failedTurn(await newSession(ideaUuid), { executionUuid: run });
      const items = await list();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ key: runKey(run), reasonParams: { interruptedReason: "crash", errorText: LIMIT.message } });
      expect(await keys({ types: ["exec_interrupted"] })).toEqual([runKey(run)]);
      expect(await keys({ types: ["exec_failed_turn"] })).toEqual([]);
    });

    it("is one item without a stored link, matched by agent, connection, conversation and time", async () => {
      const run = await newRun({ updatedAt: at(STOP + 1) });
      const scoped = await newRun({ sessionId: `task:${taskUuid}`, entityUuid: await newTask(), updatedAt: at(STOP) });
      await failedTurn(await newSession(ideaUuid));
      const [byRun, byScoped] = [run, scoped].map((uuid) => async () => (await list()).find((item) => item.key === runKey(uuid)));
      expect(await keys()).toEqual([runKey(run), runKey(scoped)].sort());
      expect((await byRun())?.reasonParams?.errorText).toBe(LIMIT.message);
      expect((await byScoped())?.reasonParams).not.toHaveProperty("errorText");
    });

    it("stays two items when the unlinked run is from another connection or another time", async () => {
      for (const over of [{ connectionUuid: randomUUID() }, { updatedAt: at(STOP - 3) }]) {
        const idea = await w.newIdea();
        await newRun({ entityUuid: await newTask(), directIdeaUuid: idea, ...over });
        await failedTurn(await newSession(idea, { directIdeaUuid: idea }));
      }
      expect((await list()).map((item) => item.type).sort()).toEqual(["exec_failed_turn", "exec_failed_turn", "exec_interrupted", "exec_interrupted"]);
    });

    it("shows the error of a merged batch, whose later turns never ran", async () => {
      const run = await newRun({ entityType: "idea", entityUuid: ideaUuid });
      const session = await newSession(ideaUuid);
      const failed = await failedTurn(session, { executionUuid: run });
      await newTurn(session, 2, { status: "merged", startedAt: null, endedAt: null });
      expect((await list())[0]).toMatchObject({ key: runKey(run), reasonParams: { errorText: LIMIT.message } });
      await db.daemonExecution.update({ where: { uuid: run }, data: { status: "ended", updatedAt: at(STOP) } });
      expect(await keys()).toEqual([turnKey(failed)]);
    });

    it("doesn't come back as a failed turn when the run is finished, given away or continued", async () => {
      for (const linked of [true, false]) {
        const cases: Array<[Partial<Prisma.TaskUncheckedCreateInput>, RunInput | null]> = [
          [{ status: "done" }, null],
          [{ assigneeUuid: other.actorUuid, assignedAt: at(11) }, null],
          [{}, { status: "ended", startedAt: at(12), updatedAt: at(13) }],
        ];
        for (const [task, newer] of cases) {
          const idea = await w.newIdea();
          const entityUuid = await newTask(task);
          const run = await newRun({ entityUuid, directIdeaUuid: idea });
          if (newer) await elsewhere({ entityUuid, directIdeaUuid: idea, ...newer });
          await failedTurn(await newSession(idea, { directIdeaUuid: idea }), linked ? { executionUuid: run } : {});
        }
      }
      for (const types of [undefined, ["exec_failed_turn"], ["exec_interrupted"]] as const) {
        expect(await keys({ types: types && [...types] })).toEqual([]);
      }
    });

    it("doesn't come back as a failed turn after a resume, which creates no turn", async () => {
      for (const sessionId of [ideaUuid, `task:${taskUuid}`, "started-in-a-terminal"]) {
        const run = await newRun({
          sessionId: sessionId.startsWith("task:") ? sessionId : "", connectionUuid: randomUUID(),
          status: "running", interruptedReason: null, startedAt: at(12), updatedAt: at(12),
        });
        await failedTurn(await newSession(sessionId), { executionUuid: run });
      }
      expect(await keys()).toEqual([]);
    });

    it("shows no error text for a person's stop, or for a later stop of the resumed run", async () => {
      const byPerson = await newRun({ interruptedReason: "user" });
      const session = await newSession(ideaUuid);
      await failedTurn(session, { executionUuid: byPerson });
      const resumed = await newRun({ entityUuid: await newTask(), startedAt: at(10.5), updatedAt: at(11) });
      await failedTurn(session, { executionUuid: resumed }, 2);
      const items = await list();
      expect(items.map((item) => item.key).sort()).toEqual([runKey(byPerson), runKey(resumed)].sort());
      for (const item of items) expect(item.reasonParams).not.toHaveProperty("errorText");
    });

    it("shows the error text of a fast crash when the agent's clock is ahead", async () => {
      const run = await newRun({ startedAt: at(STOP + 5), updatedAt: at(STOP + 0.05) });
      await failedTurn(await newSession(ideaUuid), { executionUuid: run });
      expect((await list())[0]).toMatchObject({ key: runKey(run), reasonParams: { errorText: LIMIT.message } });
    });

    it("shows the error text of a failed turn without an end time", async () => {
      const run = await newRun();
      await failedTurn(await newSession(`task:${taskUuid}`), { executionUuid: run, createdAt: at(STOP - 1), endedAt: null });
      expect((await list())[0]).toMatchObject({ key: runKey(run), reasonParams: { errorText: LIMIT.message } });
    });
  });

  it("reads newer runs only back to the oldest stop that can still be listed", async () => {
    await newRun({ entityUuid: await newTask({ status: "done" }), updatedAt: at(2) });
    await newRun({ entityUuid: await newTask({ assigneeUuid: other.actorUuid, assignedAt: at(4) }), updatedAt: at(3) });
    await failedTurn(await newSession(`task:${await newTask({ status: "closed" })}`), { endedAt: at(4) });
    const stopped = await newRun();
    const query = vi.spyOn(db.daemonExecution, "findMany");
    expect(await keys()).toEqual([runKey(stopped)]);
    const newerRuns = query.mock.calls.map(([args]) => args!.where!).filter((where) => where.updatedAt);
    query.mockRestore();
    expect(newerRuns).toMatchObject([{ updatedAt: { gt: at(STOP) }, OR: [{ entityUuid: { in: [taskUuid] } }, {}, {}] }]);
  });

  describe("a failed turn whose run isn't interrupted", () => {
    it("shows the error text", async () => {
      const turn = await failedTurn(await newSession(ideaUuid));
      expect((await list())[0]).toMatchObject({ key: turnKey(turn), reasonParams: { agentName: "Riker", errorText: LIMIT.message } });
    });

    it("stays when it has no end time, so its own start isn't newer work", async () => {
      const turn = await failedTurn(await newSession(ideaUuid), { endedAt: null });
      expect(await keys()).toEqual([turnKey(turn)]);
    });

    it("stays when its own run only looks newer because the agent's clock is ahead", async () => {
      const kept = [];
      for (const linked of [true, false]) {
        for (const task of [false, true]) {
          const [idea, entityUuid] = [await w.newIdea(), await newTask()];
          // A wake that failed during setup: its run was never interrupted, and a snapshot ended it.
          const run = await newRun({
            entityUuid, directIdeaUuid: idea, sessionId: task ? `task:${entityUuid}` : "",
            status: "ended", interruptedReason: null, startedAt: at(STOP + 5), updatedAt: at(STOP + 0.05),
          });
          const session = await newSession(task ? `task:${entityUuid}` : idea, { directIdeaUuid: idea });
          kept.push(turnKey(await failedTurn(session, linked ? { executionUuid: run } : {})));
        }
      }
      expect(await keys()).toEqual(kept.sort());
    });

    it("leaves when its run was resumed seconds after the stop, still going or finished", async () => {
      for (const resumed of [{ status: "running", updatedAt: at(STOP + 0.1) }, { status: "ended", updatedAt: at(STOP + 0.5) }]) {
        const entityUuid = await newTask();
        const run = await newRun({ entityUuid, interruptedReason: null, startedAt: at(STOP + 0.1), ...resumed });
        await failedTurn(await newSession(`task:${entityUuid}`), { executionUuid: run });
      }
      expect(await keys()).toEqual([]);
    });

    it("about a task or review leaves for newer work on that item only", async () => {
      const review = `review:task:${taskUuid}`;
      const [task, reviewed] = [await failedTurn(await newSession(`task:${taskUuid}`)), await failedTurn(await newSession(review))];
      // Another agent's failed wake for the idea, so the query loads every newer run of the idea.
      const others = await failedTurn(await newSession(ideaUuid, { agentUuid: other.actorUuid }));
      const newer = { status: "running", startedAt: at(12), updatedAt: at(13) };
      await elsewhere({ ...newer, entityUuid: await newTask() }); // another task of the same idea
      const ideaTurn = await newSession(ideaUuid);
      await newTurn(ideaTurn, 1, { status: "running", createdAt: at(11), startedAt: at(12), endedAt: null });
      await elsewhere({ entityUuid: taskUuid, status: "running", startedAt: at(2), updatedAt: at(30) });
      expect(await keys()).toEqual([turnKey(task), turnKey(reviewed), turnKey(others)].sort());
      await elsewhere(newer);
      expect(await keys()).toEqual([turnKey(others)]);
    });

    it("about a task or proposal leaves when that item is finished, not when only another one is", async () => {
      const [done, closed] = [await newTask({ status: "done" }), await newTask({ status: "closed" })];
      const [approved, draft] = [await w.newProposal([ideaUuid], { status: "approved" }), await w.newProposal([ideaUuid], { status: "draft" })];
      const finished = [`task:${done}`, `review:task:${closed}`, `review:proposal:${approved}`];
      for (const conversation of finished) await failedTurn(await newSession(conversation));
      const kept = [];
      for (const conversation of [`task:${taskUuid}`, `review:task:${await newTask({ status: "to_verify" })}`, `review:proposal:${draft}`]) {
        kept.push(turnKey(await failedTurn(await newSession(conversation))));
      }
      expect(await keys({ types: ["exec_failed_turn"] })).toEqual(kept.sort());
    });

    it("about an idea leaves for a newer run on any task of the idea", async () => {
      const turn = await failedTurn(await newSession(ideaUuid));
      const entityUuid = await newTask();
      await elsewhere({ entityUuid, status: "running", startedAt: at(2), updatedAt: at(30) });
      await elsewhere({ entityUuid, agentUuid: other.actorUuid, status: "running", startedAt: at(12), updatedAt: at(13) });
      expect(await keys()).toEqual([turnKey(turn)]);
      await elsewhere({ entityUuid, status: "ended", startedAt: at(12), updatedAt: at(13) });
      expect(await keys()).toEqual([]);
    });

    it("about an idea leaves for a newer turn in any conversation of the idea", async () => {
      const turn = await failedTurn(await newSession(ideaUuid));
      const session = await newSession(`task:${taskUuid}`);
      await newTurn(session, 1, { createdAt: at(1), startedAt: at(2), endedAt: at(30) }); // already running at the stop
      await newTurn(session, 2, { status: "merged", createdAt: at(11), startedAt: null, endedAt: null });
      await newTurn(session, 3, { status: "pending", createdAt: at(9), startedAt: null, endedAt: null });
      await newTurn(await newSession(`task:${taskUuid}`, { agentUuid: other.actorUuid }), 1, { startedAt: at(12) });
      expect(await keys()).toEqual([turnKey(turn)]);
      await newTurn(session, 4, { status: "pending", createdAt: at(11), startedAt: null, endedAt: null });
      expect(await keys()).toEqual([]);
    });

    it("about an idea stays while a wake in another conversation of the idea has not started", async () => {
      const turn = await failedTurn(await newSession(ideaUuid));
      const session = await newSession(`task:${taskUuid}`);
      const wake = await newTurn(session, 1, { trigger: "resume", status: "pending", createdAt: at(11), startedAt: null, endedAt: null });
      expect(await keys()).toEqual([turnKey(turn)]);
      // Closed as never started: still no work.
      await db.daemonSessionTurn.update({ where: { uuid: wake }, data: { status: "interrupted", interruptedReason: WAKE_NOT_STARTED, endedAt: at(16) } });
      expect(await keys()).toEqual([turnKey(turn)]);
      await db.daemonSessionTurn.update({ where: { uuid: wake }, data: { status: "running", interruptedReason: null, startedAt: at(12), endedAt: null } });
      expect(await keys()).toEqual([]);
    });

    it("about an idea stays while the run of a wake in another conversation of the idea has not started", async () => {
      const turn = await failedTurn(await newSession(ideaUuid));
      const review = await failedTurn(await newSession(`review:task:${taskUuid}`));
      expect(await keys()).toEqual([turnKey(turn), turnKey(review)].sort());
      // The wake of an interrupted run sets the run to `running` when it is sent.
      const run = await elsewhere({ status: "running", startedAt: at(12), updatedAt: at(12) });
      const wake = await newTurn(await newSession(`task:${taskUuid}`), 1, {
        trigger: "resume", status: "pending", executionUuid: run, createdAt: at(12), startedAt: null, endedAt: null,
      });
      // For the conversation about the task itself, the run counts as before.
      expect(await keys()).toEqual([turnKey(turn)]);
      // In the daemon's queue: still not started.
      await db.daemonExecution.update({ where: { uuid: run }, data: { status: "queued", startedAt: null, updatedAt: at(13) } });
      expect(await keys()).toEqual([turnKey(turn)]);
      // Another run on the idea has no such turn, so it counts.
      const other = await elsewhere({ entityUuid: await newTask(), status: "queued", startedAt: null, updatedAt: at(13) });
      expect(await keys()).toEqual([]);
      await db.daemonExecution.delete({ where: { uuid: other } });
      await db.daemonSessionTurn.update({ where: { uuid: wake }, data: { status: "running", startedAt: at(14) } });
      await db.daemonExecution.update({ where: { uuid: run }, data: { status: "running", startedAt: at(14), updatedAt: at(14) } });
      expect(await keys()).toEqual([]);
    });

    it("about an idea leaves for its own run, also while a wake of that run has not started", async () => {
      const run = await elsewhere({ entityType: "idea", entityUuid: ideaUuid, status: "running", startedAt: at(12), updatedAt: at(12) });
      const turn = await failedTurn(await newSession(ideaUuid), { executionUuid: run });
      await newTurn(await newSession(`task:${taskUuid}`), 1, {
        trigger: "resume", status: "pending", executionUuid: run, createdAt: at(12), startedAt: null, endedAt: null,
      });
      expect(await keys()).toEqual([]);
      // The run is what took the item out.
      await db.daemonExecution.update({ where: { uuid: run }, data: { startedAt: at(1) } });
      expect(await keys()).toEqual([turnKey(turn)]);
    });

    it("leaves when its task or idea was given away after the stop, not before", async () => {
      await failedTurn(await newSession(`task:${await newTask({ assigneeUuid: other.actorUuid, assignedAt: at(11) })}`));
      const task = await failedTurn(await newSession(`review:task:${await newTask({ assigneeUuid: other.actorUuid })}`));
      const [given, before] = [await w.newIdea(), await w.newIdea()];
      for (const [uuid, assignedAt] of [[given, at(11)], [before, at(9)]] as const) {
        await db.idea.update({ where: { uuid }, data: { assigneeType: "agent", assigneeUuid: other.actorUuid, assignedAt } });
      }
      await failedTurn(await newSession(given, { directIdeaUuid: given }));
      const idea = await failedTurn(await newSession(before, { directIdeaUuid: before }));
      expect(await keys()).toEqual([turnKey(task), turnKey(idea)].sort());
    });

    it("in a proposal review or a terminal conversation stays without newer work there", async () => {
      const proposal = await w.newProposal([ideaUuid], { status: "draft" });
      const review = await failedTurn(await newSession(`review:proposal:${proposal}`));
      const terminal = await failedTurn(await newSession("started-in-a-terminal"));
      await elsewhere({ status: "running", startedAt: at(12), updatedAt: at(13) });
      expect(await keys()).toEqual([turnKey(review), turnKey(terminal)].sort());
      await elsewhere({ entityType: "proposal", entityUuid: proposal, status: "running", startedAt: at(12), updatedAt: at(13) });
      expect(await keys()).toEqual([turnKey(terminal)]);
    });
  });

  it("counts the same items on the page, in the sidebar number and in the daily summaries", async () => {
    const run = await newRun();
    await failedTurn(await newSession(ideaUuid), { executionUuid: run });
    const continued = await newTask();
    await newRun({ entityUuid: continued });
    await elsewhere({ entityUuid: continued, status: "running", startedAt: at(12), updatedAt: at(13) });

    const page = await service.getPendingActions(w.person);
    expect(page.items.map((item) => item.key)).toEqual([runKey(run)]);
    expect(page.counts).toMatchObject({ total: 1, byType: { exec_interrupted: 1, exec_failed_turn: 0 } });

    const { waitingRequests } = await import("../external-comms/user-notices-enqueue");
    expect((await waitingRequests(w.companyUuid, w.person.actorUuid, new Date())).items).toEqual(page.items);

    const { runPendingDigest } = await import("../pending-digest.service");
    await runPendingDigest({ hour: 0, lock: async (fn) => ({ acquired: true, value: await fn() }) });
    const digests = await db.notification.findMany({ where: { companyUuid: w.companyUuid, action: "pending_digest" } });
    expect(digests.map((digest) => digest.message)).toEqual([expect.stringMatching(/^1 item waiting on you/)]);
  });
});
