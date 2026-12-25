/**
 * Where a wake for a task, proposal or document starts when an idea of its lineage is pinned to the agent.
 * Runs the real services on an in-memory database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

import { getAgentInstances } from "@/lib/agent-instances";
import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { createTurnAndResolveTarget, type WakeNotificationContext } from "@/services/notification-turn";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let projectUuid: string;
let owner: UserAuthContext;
let agentUuid: string;
let otherAgent: string;

const HOST = "host";
type Pin = { assigneeType: string; assigneeUuid: string; cwdHost?: string; runtimeCwd?: string };

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

/** Adds the folder as an instance of the agent, and brings it online unless told otherwise. */
async function pinTo(cwd: string, { agent = agentUuid, online = true } = {}): Promise<Pin> {
  const place = { companyUuid, agentUuid: agent, host: HOST, cwd };
  const { uuid } = await db.agentInstance.create({ data: place });
  if (online) await db.daemonConnection.create({ data: { ...place, agentInstanceUuid: uuid, clientType: "claude_code", status: "online" } });
  return { assigneeType: "agent_instance", assigneeUuid: uuid };
}

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "pins" } })).uuid;
  owner = { type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, oidcSub: companyUuid } })).uuid };
  projectUuid = (await db.project.create({ data: { companyUuid, name: "project", createdByUuid: owner.actorUuid } })).uuid;
  const agent = async (name: string) =>
    (await db.agent.create({ data: { companyUuid, name, ownerUuid: owner.actorUuid, roles: ["admin_agent"] } })).uuid;
  agentUuid = await agent("runner");
  otherAgent = await agent("other");
  // Connections are listed by folder, so an agent without a pin starts here.
  await pinTo("/a-first");
});

const common = () => ({ companyUuid, projectUuid, title: "work", createdByUuid: owner.actorUuid });
const newIdea = async (pin?: Pin, parentUuid?: string) => (await db.idea.create({ data: { ...common(), ...pin, parentUuid } })).uuid;
const newProposal = async (ideaUuid: string) =>
  (await db.proposal.create({ data: { ...common(), inputType: "idea", inputUuids: [ideaUuid] } })).uuid;
const newTask = async (link: { ideaUuid?: string; proposalUuid?: string }, pin?: Pin) =>
  (await db.task.create({ data: { ...common(), ...link, ...(pin ?? { assigneeType: "agent", assigneeUuid: agentUuid }) } })).uuid;

type Work = Pick<WakeNotificationContext, "entityType" | "entityUuid" | "action">;
/** Every kind of work under an idea, with an action that wakes an agent for it. */
const works: Record<string, (ideaUuid: string) => Promise<Work>> = {
  "quick task": async (ideaUuid) => ({ entityType: "task", entityUuid: await newTask({ ideaUuid }), action: "task_assigned" }),
  "task of a proposal": async (ideaUuid) =>
    ({ entityType: "task", entityUuid: await newTask({ proposalUuid: await newProposal(ideaUuid) }), action: "task_reopened" }),
  proposal: async (ideaUuid) => ({ entityType: "proposal", entityUuid: await newProposal(ideaUuid), action: "proposal_approved" }),
  document: async (ideaUuid) => ({
    entityType: "document", action: "questions_answered",
    entityUuid: (await db.document.create({ data: { ...common(), type: "prd", proposalUuid: await newProposal(ideaUuid) } })).uuid,
  }),
};
const kinds = Object.entries(works);

const wake = (work: Work, extra: Partial<WakeNotificationContext> = {}) =>
  createTurnAndResolveTarget({ companyUuid, projectUuid, recipientType: "agent", recipientUuid: agentUuid, ...work, ...extra });
/** The folder where the wake starts, checked against the session of its turn. */
async function folderOf(work: Work, extra?: Partial<WakeNotificationContext>) {
  const { turn, targetConnectionUuid, runtimeCwd, suppressWake } = await wake(work, extra);
  expect(suppressWake).toBe(false);
  const session = await db.daemonSession.findUniqueOrThrow({ where: { uuid: turn!.sessionUuid } });
  expect(session).toMatchObject({ agentUuid, originConnectionUuid: targetConnectionUuid, runtimeCwd });
  return runtimeCwd;
}
const notifiesOnly = async (work: Work) => {
  expect(await wake(work)).toMatchObject({ turn: null, targetConnectionUuid: null, suppressWake: true });
  expect(await db.daemonSessionTurn.count({ where: { session: { agentUuid } } })).toBe(0);
};

/** Saves the owner's fixed folder, and brings it online. */
async function saveFixedFolder(cwd = "/b-fixed") {
  await pinTo(cwd);
  await db.projectAgentCwdPreference.create({ data: { companyUuid, userUuid: owner.actorUuid, projectUuid, agentUuid, host: HOST, cwd } });
}
/** Gives the idea a session that is online in another folder. */
async function openSession(ideaUuid: string, cwd = "/c-session") {
  await pinTo(cwd);
  const { uuid } = await db.daemonConnection.findFirstOrThrow({ where: { agentUuid, cwd } });
  await db.daemonSession.create({
    data: { companyUuid, agentUuid, sessionId: ideaUuid, directIdeaUuid: ideaUuid, originConnectionUuid: uuid, runtimeCwd: cwd },
  });
}
/** An idea below a root idea. */
const childIdea = async (own?: Pin, root?: Pin) => newIdea(own, await newIdea(root));

describe.each(kinds)("a wake for a %s below the root idea", (_name, create) => {
  it.each([
    ["nothing else is set", false, false],
    ["a fixed folder is saved", true, false],
    ["the idea's session is online elsewhere", false, true],
    ["both apply", true, true],
  ])("starts in the folder of its own idea when only that idea is pinned and %s", async (_case, fixed, session) => {
    const idea = await childIdea(await pinTo("/own"));
    if (fixed) await saveFixedFolder();
    if (session) await openSession(idea);
    expect(await folderOf(await create(idea))).toBe("/own");
  });

  it("only notifies when that folder is offline, whatever else is online", async () => {
    const idea = await childIdea(await pinTo("/own", { online: false }));
    await saveFixedFolder();
    await openSession(idea);
    await notifiesOnly(await create(idea));
  });

  it("takes the root idea's folder when both ideas are pinned, also when it is offline", async () => {
    const own = await pinTo("/own");
    expect(await folderOf(await create(await childIdea(own, await pinTo("/root"))))).toBe("/root");
    await db.daemonSession.deleteMany({ where: { agentUuid } });
    await notifiesOnly(await create(await childIdea(own, await pinTo("/root-offline", { online: false }))));
  });

  it("takes the pin of its own idea when the root idea is pinned to another agent", async () => {
    const root = await pinTo("/others", { agent: otherAgent });
    expect(await folderOf(await create(await childIdea(await pinTo("/own"), root)))).toBe("/own");
  });

  it("ignores its own idea's pin to another agent", async () => {
    const idea = await childIdea(await pinTo("/others", { agent: otherAgent }));
    await saveFixedFolder();
    expect(await folderOf(await create(idea))).toBe("/b-fixed");
  });

  it("without a pin, follows the online session, then the fixed folder", async () => {
    const [withSession, without] = [await childIdea(), await childIdea()];
    await saveFixedFolder();
    await openSession(withSession);
    expect(await folderOf(await create(withSession))).toBe("/c-session");
    expect(await folderOf(await create(without))).toBe("/b-fixed");
  });
});

describe("a task below the root idea", () => {
  const task = async (ideaUuid: string, pin?: Pin): Promise<Work> =>
    ({ entityType: "task", entityUuid: await newTask({ ideaUuid }, pin), action: "task_assigned" });

  it("keeps its own pin before both ideas", async () => {
    const idea = await childIdea(await pinTo("/own"), await pinTo("/root"));
    expect(await folderOf(await task(idea, await pinTo("/task")))).toBe("/task");
  });

  it("starts in a discovered folder of its own idea, on that host", async () => {
    const idea = await childIdea({ ...(await pinTo("/own", { online: false })), cwdHost: HOST, runtimeCwd: "/discovered" });
    expect(await folderOf(await task(idea))).toBe("/discovered");
  });

  it("without a pin, session or fixed folder, starts in the first online folder", async () => {
    await pinTo("/z-last");
    expect(await folderOf(await task(await childIdea()))).toBe("/a-first");
  });

  it("starts in the folder that the assign dialog shows", async () => {
    const [own, root] = [await pinTo("/own"), await pinTo("/root")];
    await saveFixedFolder();
    for (const [idea, folder] of [
      [await childIdea(own), "/own"], [await childIdea(own, root), "/root"], [await childIdea(undefined, root), "/root"], [await childIdea(), "/b-fixed"],
    ]) {
      const work = await task(idea);
      expect((await getAgentInstances(owner, agentUuid, projectUuid, work.entityUuid)).resolvedTarget?.cwd).toBe(folder);
      expect(await folderOf(work)).toBe(folder);
    }
  });
});

describe("wakes that keep their order", () => {
  it("an idea takes its own pin before the root idea's, then the root idea's", async () => {
    const root = await pinTo("/root");
    const wakeFor = (entityUuid: string): Work => ({ entityType: "idea", entityUuid, action: "idea_claimed" });
    expect(await folderOf(wakeFor(await childIdea(await pinTo("/own"), root)))).toBe("/own");
    expect(await folderOf(wakeFor(await childIdea(undefined, root)))).toBe("/root");
  });

  it("a mention takes only the folder it carries", async () => {
    const entityUuid = await newTask({ ideaUuid: await childIdea(await pinTo("/own")) });
    const mention: Work = { entityType: "task", entityUuid, action: "mentioned" };
    await saveFixedFolder();
    await pinTo("/typed");
    expect(await folderOf(mention, { pinnedHost: HOST, pinnedCwd: "/typed" })).toBe("/typed");
    await db.daemonSession.deleteMany({ where: { agentUuid } });
    expect(await folderOf(mention)).toBe("/b-fixed");
  });

  it("a mention that resumes the agent's work takes its own idea's pin, not the root idea's", async () => {
    const [own, root] = [await pinTo("/own"), await pinTo("/root")];
    const resume = async (idea: string) =>
      folderOf({ entityType: "task", entityUuid: await newTask({ ideaUuid: idea }), action: "mentioned" }, { resumeOwnSession: true });
    expect(await resume(await childIdea(own, root))).toBe("/own");
    expect(await resume(await childIdea(undefined, root))).toBe("/a-first");
  });
});
