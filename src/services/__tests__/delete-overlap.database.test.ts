// A delete of a project, a company or an agent that overlaps a call which locks some of the same rows. Before the
// locks had one order, PostgreSQL ended one of the two calls as a deadlock victim. Needs several real connections.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, logged: [] as unknown[][] }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
// A delivery logs its failure and tries again later, so a deadlock there shows only in the log.
vi.mock("@/lib/logger", () => {
  const logger: Record<string, unknown> = { error: (...args: unknown[]) => { state.logged.push(args); }, child: () => logger };
  for (const level of ["fatal", "warn", "info", "debug", "trace"]) logger[level] = () => {};
  return { default: logger, createRequestLogger: () => logger };
});
vi.mock("@/services/daemon-instruction.service", () => ({ deliverTurnPing: vi.fn() }));

import { deleteAgent } from "@/services/agent.service";
import { deleteCompany } from "@/services/company.service";
import { deleteIdea } from "@/services/idea.service";
import { recoverTaskAssignments } from "@/services/notification-listener";
import { deleteProject } from "@/services/project.service";
import { handoffProjectTeam } from "@/services/project-team-handoff.service";
import { closeSession, heartbeatSession } from "@/services/session.service";
import { claimTaskWithAssignmentActivity } from "@/services/task.service";
import {
  createWorld, isOperation, lockOf, overlapCalls, startPostgresDatabase, type PausePoint, type QueryCall, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `delete-overlap-${process.pid}`;

const OK = { value: expect.anything() };
/** The first row lock that a call takes, whichever row that is. */
const firstLock = ({ sql }: QueryCall) => /FOR (UPDATE|KEY SHARE)/.test(sql);

describe.skipIf(!databaseUrl)("a delete that overlaps a call on the same rows", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startPostgresDatabase>>;
  let db: PrismaClient;
  let w: World;
  let homer: AgentAuthContext;
  let attempts: MockInstance;

  beforeAll(async () => {
    vi.stubEnv("NEXTAUTH_SECRET", "delete-overlap-test-secret");
    backend = await startPostgresDatabase(databaseUrl!, "delete_overlap", APP);
    db = backend.db;
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await backend?.stop();
  }, 60_000);
  beforeEach(async () => {
    state.db = db;
    state.logged.length = 0;
    attempts = vi.spyOn(db, "$transaction").mockClear();
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["developer_agent"]);
  });

  const overlap = (first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>) =>
    overlapCalls(db, APP, (client) => { state.db = client; }, first, at, second);
  const removeProject = () => deleteProject(w.companyUuid, w.projectUuid, w.person);
  const removeCompany = async () => deleteCompany((await db.company.findUniqueOrThrow({ where: { uuid: w.companyUuid } })).id);
  /** How many transactions of the second call PostgreSQL ended as a deadlock victim. A hand-off runs again after one, so its result does not show it. */
  const deadlocksOfSecond = async () => (await Promise.allSettled(attempts.mock.results.map((attempt) => attempt.value)))
    .filter((ended) => ended.status === "rejected" && /40P01|deadlock detected/.test(JSON.stringify(ended.reason?.meta ?? ended.reason?.message))).length;
  const newTask = async (over: { ideaUuid?: string } = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", createdByUuid: w.person.actorUuid, ...over,
  } })).uuid;

  describe.each(["project", "company"] as const)("of a %s, and the delivery of a task assignment in it", (what) => {
    let taskUuid: string;
    beforeEach(async () => {
      taskUuid = await newTask();
      await claimTaskWithAssignmentActivity(
        { companyUuid: w.companyUuid, taskUuid, assigneeType: "agent", assigneeUuid: homer.actorUuid },
        { actorType: "user", actorUuid: w.person.actorUuid },
      );
      expect(await deliveries({ deliveredAt: null })).toBe(1);
    });
    const deliveries = (where: { deliveredAt?: null } = {}) => db.taskAssignmentDelivery.count({ where: { ...where, activity: { companyUuid: w.companyUuid } } });
    const deliver = async () => { await recoverTaskAssignments(); return "done"; };
    const remove = () => (what === "project" ? removeProject() : removeCompany());
    const told = () => db.notification.count({ where: { companyUuid: w.companyUuid, action: "task_assigned", recipientUuid: homer.actorUuid } });

    it.each([
      ["its first lock", { after: firstLock }], ["the lock on its own row", { after: lockOf("TaskAssignmentDelivery") }],
    ])("the delivery first, after %s: both go through", async (_step, at) => {
      const results = await overlap(deliver, at, remove);
      expect(results).toEqual([OK, OK]);
      expect(state.logged).toEqual([]);
      // A company delete that the task lock does not hold up takes the delivery row first, and the delivery then leaves
      // it alone. In every other case the agent is told. A notification has no link to its project or company.
      const takenFirst = what === "company" && at.after === firstLock;
      expect(await told()).toBe(takenFirst ? 0 : 1);
      expect(await db.task.count({ where: { uuid: taskUuid } })).toBe(0);
      expect(await deliveries()).toBe(0);
    });

    it("the delete first, after it holds the task or the delivery row: nothing is delivered", async () => {
      const at = what === "project" ? { after: lockOf("Task") } : { after: isOperation("Activity", "deleteMany") };
      const results = await overlap(remove, at, deliver);
      expect(results).toEqual([OK, OK]);
      expect(state.logged).toEqual([]);
      expect(await told()).toBe(0);
      expect(await deliveries()).toBe(0);
    });
  });

  describe("and a team hand-off of a project's ideas", () => {
    let ideaUuids: string[];
    let token: string;
    let lead: AgentAuthContext;
    beforeEach(async () => {
      lead = await w.newAgent("Lead", ["admin_agent"]);
      const scope = { companyUuid: w.companyUuid, ownerUuid: w.person.actorUuid };
      const { uuid: templateUuid } = await db.agentTeam.create({ data: { ...scope, name: "Team", members: { create: { role: "lead", agentUuid: lead.actorUuid } } } });
      await db.projectAgentTeam.create({ data: { ...scope, projectUuid: w.projectUuid, templateUuid, templateName: "Team", snapshot: { lead: [lead.actorUuid] } } });
      // The lead works in one fixed folder for this project, so the hand-off also writes the folder choice.
      await db.projectAgentCwdPreference.create({ data: {
        companyUuid: w.companyUuid, userUuid: w.person.actorUuid, projectUuid: w.projectUuid, agentUuid: lead.actorUuid, host: "host", cwd: "/work",
      } });
      ideaUuids = [await w.newIdea(), await w.newIdea()];
      await db.idea.updateMany({ where: { uuid: { in: ideaUuids } }, data: { status: "elaborating", elaborationStatus: null, assigneeType: "user", assigneeUuid: w.person.actorUuid } });
      const preview = await handoffProjectTeam(w.person, w.projectUuid, { leadAgentUuid: lead.actorUuid, preview: true });
      token = (preview as { confirmationToken: string }).confirmationToken;
      handOff = () => handoffProjectTeam(w.person, w.projectUuid, { leadAgentUuid: lead.actorUuid, confirmationToken: token });
    });
    let handOff: () => Promise<unknown>;
    const owners = async () => (await db.idea.findMany({ where: { uuid: { in: ideaUuids } }, select: { assigneeType: true, assigneeUuid: true } }));
    const ownedBy = (assigneeType: string | null, assigneeUuid: string | null) => ideaUuids.map(() => ({ assigneeType, assigneeUuid }));

    it("of the project, the hand-off first: the ideas change owner, then the project goes", async () => {
      const results = await overlap(handOff, { after: isOperation("ProjectAgentCwdPreference", "update") }, removeProject);
      expect(results).toEqual([{ value: expect.objectContaining({ changedCount: 2 }) }, OK]);
      expect(await db.idea.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    it("of the project, the delete first: the hand-off finds no project", async () => {
      const [removed, handed] = await overlap(removeProject, { after: lockOf("Task") }, handOff);
      expect(removed).toEqual(OK);
      expect(handed).toMatchObject({ error: { code: "NOT_FOUND" } });
      expect(await deadlocksOfSecond()).toBe(0);
      expect(await db.idea.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
      expect(await db.projectAgentCwdPreference.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });

    const removeLead = () => deleteAgent(w.person, lead.actorUuid);

    it("of the new lead, the hand-off first: the deletion releases the ideas", async () => {
      const results = await overlap(handOff, { after: isOperation("Idea", "updateMany") }, removeLead);
      expect(results).toEqual([{ value: expect.objectContaining({ changedCount: 2 }) }, OK]);
      expect(await db.agent.count({ where: { uuid: lead.actorUuid } })).toBe(0);
      expect(await owners()).toEqual(ownedBy(null, null));
    });

    it("of the new lead, after the deletion has read the lead's ideas: the hand-off is refused", async () => {
      const [removed, handed] = await overlap(removeLead, { after: isOperation("Idea", "findMany") }, handOff);
      expect(removed).toEqual(OK);
      expect(handed).toMatchObject({ error: { code: "CONFLICT" } });
      expect(await db.agent.count({ where: { uuid: lead.actorUuid } })).toBe(0);
      expect(await owners()).toEqual(ownedBy("user", w.person.actorUuid));
    });
  });

  describe("of a company, and the delete of one of its ideas", () => {
    let ideaUuid: string;
    beforeEach(async () => {
      ideaUuid = await w.newIdea();
      await newTask({ ideaUuid });
      await w.newProposal([ideaUuid]);
    });
    const removeIdea = () => deleteIdea(ideaUuid);
    const left = async () => [await db.idea.count({ where: { companyUuid: w.companyUuid } }), await db.task.count({ where: { companyUuid: w.companyUuid } })];

    it.each([
      ["locked the idea", { after: lockOf("Idea") }], ["locked its task", { after: lockOf("Task") }], ["unlinked its task", { after: isOperation("Task", "updateMany") }],
    ])("the idea delete first, after it has %s: both go through", async (_step, at) => {
      expect(await overlap(removeIdea, at, removeCompany)).toEqual([OK, OK]);
      expect(await left()).toEqual([0, 0]);
    });

    const NO_IDEA = { error: expect.objectContaining({ code: "P2025" }) };
    it.each([
      // The idea is still free here, so its delete runs to the end before the company delete goes on.
      ["locked the projects", { after: lockOf("Project") }, OK],
      ["locked the ideas", { after: lockOf("Idea") }, NO_IDEA],
      ["deleted the tasks", { after: isOperation("Task", "deleteMany") }, NO_IDEA],
    ])("the company delete first, after it has %s: nothing is left", async (_step, at, ideaDelete) => {
      expect(await overlap(removeCompany, at, removeIdea)).toEqual([OK, ideaDelete]);
      expect(await left()).toEqual([0, 0]);
    });
  });

  describe("of an agent, and the close of one of its sessions", () => {
    let sessionUuid: string;
    beforeEach(async () => {
      const scope = { companyUuid: w.companyUuid, agentUuid: homer.actorUuid };
      sessionUuid = (await db.agentSession.create({ data: { ...scope, name: "worker" } })).uuid;
      await db.agentSessionInterval.create({ data: { ...scope, sessionUuid, startedAt: new Date() } });
      await db.sessionTaskCheckin.create({ data: { sessionUuid, taskUuid: await newTask() } });
    });
    const close = () => closeSession(w.companyUuid, sessionUuid, { uuid: homer.actorUuid });
    const remove = () => deleteAgent(w.person, homer.actorUuid);
    const left = async () => [await db.agent.count({ where: { uuid: homer.actorUuid } }), await db.agentSession.count({ where: { uuid: sessionUuid } })];

    it("the close first: the session is closed, then the agent goes", async () => {
      const results = await overlap(close, { after: lockOf("AgentSession") }, remove);
      expect(results).toEqual([{ value: expect.objectContaining({ status: "closed" }) }, OK]);
      expect(await left()).toEqual([0, 0]);
    });

    it("the deletion first: the close finds no session", async () => {
      const [removed, closed] = await overlap(remove, { after: lockOf("Agent") }, close);
      expect(removed).toEqual(OK);
      expect(closed).toMatchObject({ error: { message: "Session not found" } });
      expect(await left()).toEqual([0, 0]);
    });

    describe("or a heartbeat after a gap", () => {
      beforeEach(async () => {
        await db.agentSession.update({ where: { uuid: sessionUuid }, data: { lastActiveAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } });
      });
      const beat = async () => { await heartbeatSession(w.companyUuid, sessionUuid, { activity: "working" }); return "done"; };
      const intervals = () => db.agentSessionInterval.count({ where: { sessionUuid } });

      it.each([
        ["heartbeat", () => overlap(beat, { after: lockOf("AgentSession") }, remove)],
        ["deletion", () => overlap(remove, { after: lockOf("Agent") }, beat)],
      ])("the %s first: no interval is left behind", async (_first, run) => {
        expect(await run()).toEqual([OK, OK]);
        expect(await left()).toEqual([0, 0]);
        expect(await intervals()).toBe(0);
      });
    });
  });
});
