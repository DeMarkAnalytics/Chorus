// Who an idea ends up with when a claim or an assignment overlaps a move of the idea, another claim, or the deletion of the agent.
// Needs several real connections, which the in-memory database cannot give.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { deleteAgent } from "@/services/agent.service";
import { createConversationalIdeaSession } from "@/services/daemon-instruction.service";
import { assignIdea, claimIdea, moveIdea, moveIdeaPreview } from "@/services/idea.service";
import { requestResearch } from "@/services/research.service";
import {
  createWorld, isOperation, overlapCalls, startPostgresDatabase, type PausePoint, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-owner-race-${process.pid}`;

const OK = { value: expect.anything() };
const NO_ACCESS = { error: { name: "AssigneeAccessError", status: 403 } };
const NO_AGENT = { error: { code: "NOT_FOUND", status: 404, message: "Agent not found" } };
const WAYS = { claim: claimIdea, assignment: assignIdea };
type Way = keyof typeof WAYS;

describe.skipIf(!databaseUrl)("an idea that gets an owner while something else happens", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startPostgresDatabase>>;
  let db: PrismaClient;
  let w: World;
  let source: string;
  let target: string;
  let ideaUuid: string;

  beforeAll(async () => {
    backend = await startPostgresDatabase(databaseUrl!, "idea_owner_race", APP);
    db = backend.db;
  }, 60_000);
  afterAll(async () => { await backend?.stop(); }, 60_000);
  beforeEach(async () => {
    state.db = db;
    w = await createWorld(db);
    source = w.projectUuid;
    target = await w.newProject("target");
    ideaUuid = await w.newIdea();
    // A claim needs an idea that nobody has worked on yet.
    await db.idea.update({ where: { uuid: ideaUuid }, data: { status: "open", elaborationStatus: null } });
  });

  const overlap = (first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>) =>
    overlapCalls(db, APP, (client) => { state.db = client; }, first, at, second);
  const ideaRow = (uuid = ideaUuid) => db.idea.findUniqueOrThrow({ where: { uuid } });
  const move = (uuid = ideaUuid) => () => moveIdea(w.companyUuid, uuid, target, w.person.actorUuid);
  const give = (way: Way, assigneeType: string, assigneeUuid: string, instanceUuid?: string) => () =>
    WAYS[way]({ ideaUuid, companyUuid: w.companyUuid, assigneeType, assigneeUuid, instanceUuid });
  /** The claim or assignment has checked everything here, and has yet to write. */
  const beforeItsWrite = { before: isOperation("Idea", "update") };

  describe("someone who can edit only the old project", () => {
    beforeEach(async () => {
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: source, userUuid: w.outsider.actorUuid, role: "editor" } });
    });

    describe.each(["claim", "assignment"] as const)("gets it by %s while it is moved", (way) => {
      const toOutsider = () => give(way, "user", w.outsider.actorUuid);

      it("first: the move is refused", async () => {
        const [given, moved] = await overlap(toOutsider(), beforeItsWrite, move());
        expect(given).toEqual(OK);
        expect(moved).toMatchObject({ error: { status: 403, details: { blockedAssignees: [{ entities: [{ type: "idea", uuid: ideaUuid }] }] } } });
        expect(await ideaRow()).toMatchObject({ projectUuid: source, assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
      });

      it("after the move has checked the assignees: it is refused", async () => {
        const [moved, given] = await overlap(move(), { after: isOperation("Task", "findMany") }, toOutsider());
        expect(moved).toEqual(OK);
        expect(given).toMatchObject(NO_ACCESS);
        expect(await ideaRow()).toMatchObject({ projectUuid: target, assigneeType: null, assigneeUuid: null });
      });
    });

    it("gets a child idea while its parent is moved: the move is refused", async () => {
      const child = await w.newIdea();
      await db.idea.update({ where: { uuid: child }, data: { parentUuid: ideaUuid } });
      const toOutsider = () => assignIdea({ ideaUuid: child, companyUuid: w.companyUuid, assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
      const [given, moved] = await overlap(toOutsider, beforeItsWrite, move());
      expect(given).toEqual(OK);
      expect(moved).toMatchObject({ error: { status: 403, details: { blockedAssignees: [{ entities: [{ type: "idea", uuid: child }] }] } } });
      expect([(await ideaRow()).projectUuid, (await ideaRow(child)).projectUuid]).toEqual([source, source]);
    });

    it("has the idea and an agent of theirs has its child: the move names them in the order of the preview", async () => {
      // The child's uuid sorts before its parent's, so the order of the idea lock is not the order of the preview.
      const [child, parent] = [ideaUuid, await w.newIdea()].sort();
      const homer = await w.newAgent("Homer", ["pm_agent"]);
      await db.agent.update({ where: { uuid: homer.actorUuid }, data: { ownerUuid: w.outsider.actorUuid } });
      await db.idea.update({ where: { uuid: parent }, data: { assigneeType: "user", assigneeUuid: w.outsider.actorUuid } });
      await db.idea.update({ where: { uuid: child }, data: { parentUuid: parent, assigneeType: "agent", assigneeUuid: homer.actorUuid } });
      const preview = await moveIdeaPreview(w.companyUuid, parent, target, w.person);
      expect(preview.blockedAssignees.map((blocked) => blocked.assigneeUuid)).toEqual([w.outsider.actorUuid, homer.actorUuid]);
      const refused = await moveIdea(w.companyUuid, parent, target, w.person.actorUuid, "user", w.person).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 403, details: { blockedAssignees: preview.blockedAssignees } });
    });
  });

  it.each(["a person and an agent", "two agents"])("is claimed by %s at the same moment: one gets it", async (who) => {
    const [homer, riker] = [await w.newAgent("Homer", ["pm_agent"]), await w.newAgent("Riker", ["pm_agent"])];
    const first = who === "two agents" ? give("claim", "agent", homer.actorUuid) : give("claim", "user", w.person.actorUuid);
    const [one, two] = await overlap(first, beforeItsWrite, give("claim", "agent", riker.actorUuid));
    expect(one).toEqual(OK);
    expect(two).toMatchObject({ error: { name: "AlreadyClaimedError", message: "Idea is already claimed" } });
    expect(await ideaRow()).toMatchObject(who === "two agents"
      ? { status: "elaborating", assigneeType: "agent", assigneeUuid: homer.actorUuid }
      : { status: "elaborating", assigneeType: "user", assigneeUuid: w.person.actorUuid });
  });

  describe.each([
    { way: "claim", pinned: false }, { way: "claim", pinned: true },
    { way: "assignment", pinned: false }, { way: "assignment", pinned: true },
  ] as const)("goes to an agent by $way (pinned to an instance: $pinned) while that agent is deleted", ({ way, pinned }) => {
    let homer: AgentAuthContext;
    let toHomer: () => Promise<unknown>;
    beforeEach(async () => {
      homer = await w.newAgent("Homer", ["pm_agent"]);
      const instance = pinned
        ? await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: homer.actorUuid, host: "host", cwd: "/work" } }) : null;
      toHomer = give(way, "agent", homer.actorUuid, instance?.uuid);
    });
    const remove = () => deleteAgent(w.person, homer.actorUuid);
    const nobody = { status: "open", assigneeType: null, assigneeUuid: null };

    it("first: the deletion releases it", async () => {
      const results = await overlap(toHomer, beforeItsWrite, remove);
      expect(results).toEqual([OK, OK]);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await ideaRow()).toMatchObject(nobody);
    });

    it("after the deletion has read the agent's ideas: it is refused", async () => {
      const [removed, given] = await overlap(remove, { after: isOperation("Idea", "findMany") }, toHomer);
      expect(removed).toEqual(OK);
      expect(given).toMatchObject(NO_AGENT);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await ideaRow()).toMatchObject(nobody);
    });
  });

  describe("goes to an agent that a research request names", () => {
    let homer: AgentAuthContext;
    let instanceUuid: string;
    beforeEach(async () => {
      homer = await w.newAgent("Homer", ["pm_agent"]);
      const place = { companyUuid: w.companyUuid, agentUuid: homer.actorUuid, host: "host", cwd: "/work" };
      instanceUuid = (await db.agentInstance.create({ data: place })).uuid;
      await db.daemonConnection.create({ data: { ...place, agentInstanceUuid: instanceUuid, clientType: "claude_code", status: "online" } });
    });
    const research = (actorUuid = w.person.actorUuid) => () => requestResearch({
      companyUuid: w.companyUuid, actorUuid, actorType: "user", ideaUuid, selection: { agentUuid: homer.actorUuid, instanceUuid },
    });
    /** The request has checked the idea, the project and the agent here, and has yet to write the assignee. */
    const beforeItsWrite = { before: isOperation("Idea", "update") };

    describe("whose owner can edit only the old project, while the idea is moved", () => {
      beforeEach(async () => {
        await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: source, userUuid: w.outsider.actorUuid, role: "editor" } });
        await db.agent.update({ where: { uuid: homer.actorUuid }, data: { ownerUuid: w.outsider.actorUuid } });
      });

      it("the request first: the move is refused", async () => {
        const [asked, moved] = await overlap(research(w.outsider.actorUuid), beforeItsWrite, move());
        expect(asked).toEqual(OK);
        expect(moved).toMatchObject({ error: { status: 403, details: { blockedAssignees: [{ entities: [{ type: "idea", uuid: ideaUuid }] }] } } });
        expect(await ideaRow()).toMatchObject({ projectUuid: source, assigneeType: "agent_instance", assigneeUuid: instanceUuid });
      });

      it("after the move has checked the assignees: the request is refused", async () => {
        const [moved, asked] = await overlap(move(), { after: isOperation("Task", "findMany") }, research(w.outsider.actorUuid));
        expect(moved).toEqual(OK);
        expect(asked).toMatchObject({ error: { code: "target_changed" } });
        expect(await ideaRow()).toMatchObject({ projectUuid: target, assigneeUuid: null });
      });
    });

    const remove = () => deleteAgent(w.person, homer.actorUuid);
    const nobody = { status: "open", assigneeType: null, assigneeUuid: null };

    it("while that agent is deleted, the request first: the deletion releases the idea", async () => {
      const results = await overlap(research(), beforeItsWrite, remove);
      expect(results).toEqual([OK, OK]);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await ideaRow()).toMatchObject(nobody);
    });

    it("after the deletion has read the agent's ideas: the request is refused", async () => {
      const [removed, asked] = await overlap(remove, { after: isOperation("Idea", "findMany") }, research());
      expect(removed).toEqual(OK);
      expect(asked).toMatchObject({ error: { code: "permission_denied" } });
      expect(await ideaRow()).toMatchObject(nobody);
      expect(await db.daemonSession.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
    });
  });

  describe("is created for an agent from a description, while that agent is deleted", () => {
    let homer: AgentAuthContext;
    let create: () => Promise<unknown>;
    beforeEach(async () => {
      homer = await w.newAgent("Homer", ["pm_agent"]);
      const place = { companyUuid: w.companyUuid, agentUuid: homer.actorUuid, host: "host", cwd: "/work" };
      const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
      const connection = await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
      create = () => createConversationalIdeaSession(w.person, {
        projectUuid: source, agentUuid: homer.actorUuid, connectionUuid: connection.uuid, descriptionText: "A new idea",
      });
    });
    const remove = () => deleteAgent(w.person, homer.actorUuid);
    const created = () => db.idea.findMany({ where: { companyUuid: w.companyUuid, uuid: { not: ideaUuid } }, select: { status: true, assigneeType: true, assigneeUuid: true } });
    const sessions = () => db.daemonSession.count({ where: { companyUuid: w.companyUuid } });

    it("the creation first: the deletion releases the new idea", async () => {
      const results = await overlap(create, { before: isOperation("DaemonSession", "create") }, remove);
      expect(results).toEqual([OK, OK]);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await created()).toEqual([{ status: "open", assigneeType: null, assigneeUuid: null }]);
      expect(await sessions()).toBe(0);
    });

    it("after the deletion has read the agent's ideas: nothing is created", async () => {
      const [removed, refused] = await overlap(remove, { after: isOperation("Idea", "findMany") }, create);
      expect(removed).toEqual(OK);
      expect(refused).toMatchObject({ error: { name: "ConnectionNotVisibleError" } });
      expect(await created()).toEqual([]);
      expect(await sessions()).toBe(0);
    });
  });
});
