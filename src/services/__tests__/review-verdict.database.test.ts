import { createHash } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { createWorld, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn() } }));

import { prisma } from "@/lib/prisma";
import { createComment, listComments } from "../comment.service";
import { getReviewVersion, reviewTeamFor, type ReviewTargetType } from "../review-verdict.service";
import { submitProposal } from "../proposal.service";
import { updateTask } from "../task.service";
import { handoffTask, releaseInProgressTask } from "../task-handoff.service";

describe("stored review verdicts", () => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let world: World;
  let author: AgentAuthContext;
  let reviewer: AgentAuthContext;
  let ideaUuid: string;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
  }, 60_000);
  afterAll(async () => { await stop?.(); });

  beforeEach(async () => {
    world = await createWorld(db);
    author = await world.newAgent("Developer", ["pm_agent"]);
    reviewer = await world.newAgent("Reviewer", ["developer_agent"]);
    ideaUuid = await world.newIdea();
  });

  const target = (targetType: ReviewTargetType, targetUuid: string) => ({
    companyUuid: world.companyUuid, targetType, targetUuid,
  });
  const task = async (data: Partial<Pick<Parameters<PrismaClient["task"]["create"]>[0]["data"],
    "assigneeType" | "assigneeUuid" | "ideaUuid" | "proposalUuid" | "status" | "isDesign">> = {}) =>
    (await db.task.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Build the feature",
      createdByUuid: world.person.actorUuid, status: "in_progress",
      assigneeType: "agent", assigneeUuid: author.actorUuid, ...data,
    } })).uuid;
  const post = (item: ReturnType<typeof target>, who: AgentAuthContext | UserAuthContext, content = "VERDICT: PASS", reviewRequestUuid?: string) =>
    createComment({ ...item, content, mayBeVerdict: true, authorType: who.type, authorUuid: who.actorUuid, reviewRequestUuid });
  const saved = (commentUuid: string) => db.reviewVerdict.findUniqueOrThrow({ where: { commentUuid } });
  const authors = (...people: (AgentAuthContext | UserAuthContext)[]) => people.map(({ type, actorUuid }) => ({ type, uuid: actorUuid }));
  const actor = () => ({ type: "user" as const, uuid: world.person.actorUuid });

  it("uses the proposal creator, including a person, and preserves the response's author", async () => {
    const proposal = target("proposal", await world.newProposal([ideaUuid]));
    expect(await post(proposal, world.person)).toMatchObject({
      author: { type: "user", uuid: world.person.actorUuid, name: "person" },
      review: { verdict: "pass", relation: "self", shownAsReviewer: false },
    });
    const comment = await post(proposal, reviewer, "VERDICT: FAIL\nVERDICT: PASS WITH NOTES");
    expect(await saved(comment.uuid)).toMatchObject({
      startedByType: "agent", startedByUuid: reviewer.actorUuid, verdict: "pass_with_notes",
      relation: "independent", authors: authors(world.person),
    });
  });

  it("snapshots a task's logical agent assignee, including when pinned to an instance", async () => {
    const instance = await db.agentInstance.create({ data: {
      companyUuid: world.companyUuid, agentUuid: author.actorUuid, host: "runner", cwd: "/work",
    } });
    const uuid = await task({ assigneeType: "agent_instance", assigneeUuid: instance.uuid });
    const item = target("task", uuid);
    const old = await post(item, author);
    expect(await saved(old.uuid)).toMatchObject({ authors: authors(author), relation: "self" });
    await db.task.update({ where: { uuid }, data: { assigneeType: "agent", assigneeUuid: reviewer.actorUuid } });
    expect((await listComments(item)).comments[0].review).toEqual({ verdict: "pass", relation: "self", shownAsReviewer: true });
    const later = await post(item, author);
    expect(await saved(later.uuid)).toMatchObject({ authors: authors(reviewer), relation: "independent" });
  });

  it("counts both developers after a handoff and a later release", async () => {
    const uuid = await task();
    const item = target("task", uuid);
    await handoffTask({
      ...item, taskUuid: uuid, agentUuid: reviewer.actorUuid, reason: "Continue the work",
      actor: actor(), auth: world.person,
    });
    const before = await post(item, author);
    expect(await saved(before.uuid)).toMatchObject({ relation: "self", authors: expect.arrayContaining(authors(author, reviewer)) });
    await updateTask(uuid, { status: "in_progress" });
    await releaseInProgressTask({ ...item, taskUuid: uuid, reason: "Return to the queue", actor: actor(), auth: world.person });
    const after = await post(item, reviewer);
    expect(await saved(after.uuid)).toMatchObject({ relation: "self", authors: expect.arrayContaining(authors(author, reviewer)) });
  });

  it("collects an Idea's proposal and Quick Task authors and skips closed and design tasks", async () => {
    const proposalUuid = await world.newProposal([ideaUuid], { status: "approved" });
    await task({ proposalUuid });
    await task({ ideaUuid, assigneeUuid: reviewer.actorUuid });
    await task({ proposalUuid, isDesign: true, assigneeType: "user", assigneeUuid: world.person.actorUuid });
    await task({ ideaUuid, status: "closed", assigneeType: "user", assigneeUuid: world.outsider.actorUuid });
    const comment = await post(target("idea", ideaUuid), world.person);
    const row = await saved(comment.uuid);
    expect(row).toMatchObject({ relation: "independent", reviewedVersion: null });
    expect(row.authors).toEqual(expect.arrayContaining(authors(author, reviewer)));
    expect(row.authors).toHaveLength(2);
  });

  it("includes contributors from document-input proposals in the whole-Idea review", async () => {
    const source = await world.newProposal([ideaUuid], { status: "approved" });
    const doc = await db.document.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, proposalUuid: source,
      title: "Follow-up", type: "guide", createdByUuid: world.person.actorUuid,
    } });
    const descendant = await world.newProposal([doc.uuid], { inputType: "document" });
    await task({ proposalUuid: descendant });
    const comment = await post(target("idea", ideaUuid), author);
    expect(await saved(comment.uuid)).toMatchObject({ relation: "self", authors: authors(author) });
  });

  it("records unknown for an unassigned task without history", async () => {
    const comment = await post(target("task", await task({ assigneeType: null, assigneeUuid: null })), author);
    expect(await saved(comment.uuid)).toMatchObject({ authors: [], relation: "unknown" });
  });

  it("keeps the same version on unchanged proposal submission and changes on editing", async () => {
    const uuid = await world.newProposal([ideaUuid]);
    const item = target("proposal", uuid);
    const original = await getReviewVersion(prisma, item);
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    await submitProposal(uuid, world.companyUuid);
    expect(await getReviewVersion(prisma, item)).toBe(original);
    await db.proposal.update({ where: { uuid }, data: { description: "Revised scope" } });
    expect(await getReviewVersion(prisma, item)).not.toBe(original);
  });

  it("changes a proposal's version when only its sets change, and keeps the version of a proposal without sets", async () => {
    const uuid = await world.newProposal([ideaUuid], { status: "draft" });
    const version = () => getReviewVersion(prisma, target("proposal", uuid));
    const sets = (reason: string) => [
      { uuid: "s1", title: "Library", reason: null, taskDraftUuids: ["a"] }, { uuid: "s2", title: "App", reason, taskDraftUuids: ["b"] },
    ];
    const store = (taskSetDrafts: object[]) => db.proposal.update({ where: { uuid }, data: { taskSetDrafts } });
    const { description, documentDrafts, taskDrafts } = await db.proposal.findUniqueOrThrow({ where: { uuid } });
    // What the version was before proposals had sets.
    const sorted = (_key: string, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
    const before = createHash("sha256").update(JSON.stringify({ description, documentDrafts, taskDrafts }, sorted)).digest("hex");
    expect(await version()).toBe(before);
    await store([]);
    expect(await version()).toBe(before);

    await store(sets("Needs the package"));
    const withSets = await version();
    expect(withSets).not.toBe(before);
    await store(sets("Needs the deployment"));
    expect(await version()).not.toBe(withSets);
    await store(sets("Needs the package"));
    expect(await version()).toBe(withSets);
  });

  const request = async (item: ReturnType<typeof target>, reviewedVersion: string | null, minute: number, metadata = {}) =>
    (await db.activity.create({ data: {
      ...item, projectUuid: world.projectUuid, actorType: "agent", actorUuid: author.actorUuid, action: "review_requested",
      value: { reviewerUuid: reviewer.actorUuid, reviewedVersion, ...metadata },
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    } })).uuid;

  it("matches old requests first, including replaced ones, and matches each request once", async () => {
    const item = target("proposal", await world.newProposal([ideaUuid]));
    const old = await request(item, "version-1", 0, { replaced: true });
    await request(item, "not-delivered", 1, { delivered: false });
    const next = await request(item, "version-2", 2);

    const first = await post(item, reviewer);
    expect(first.review?.shownAsReviewer).toBe(false);
    expect(await saved(first.uuid)).toMatchObject({ reviewRequestUuid: old, requested: true, reviewedVersion: "version-1" });
    const second = await post(item, reviewer, "VERDICT: FAIL", next);
    expect(await saved(second.uuid)).toMatchObject({ reviewRequestUuid: next, reviewedVersion: "version-2", currentVersionOnFail: null });
    const third = await post(item, reviewer);
    expect(third.review?.shownAsReviewer).toBe(true);
    expect(await saved(third.uuid)).toMatchObject({ requested: false, reviewedVersion: await getReviewVersion(prisma, item) });
  });

  it("uses a legacy wake's timestamp even if its activity was logged after a resubmission", async () => {
    const item = target("task", await task());
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    const submission = async (minute: number) => (await db.activity.create({ data: {
      ...item, action: "execution_started", actorType: "agent", actorUuid: author.actorUuid,
      value: { from: "in_progress", to: "to_verify" }, createdAt: at(minute),
    } })).uuid;
    const first = await submission(0);
    const { uuid: turnUuid } = await db.daemonSessionTurn.create({ data: {
      sessionUuid: "legacy-review-session", seq: 1, trigger: "mentioned", createdAt: at(1),
    } });
    await submission(2);
    await db.activity.create({ data: {
      ...item, action: "review_requested", actorType: "agent", actorUuid: author.actorUuid,
      value: { reviewerUuid: reviewer.actorUuid, turnUuid }, createdAt: at(3),
    } });

    const comment = await post(item, reviewer);
    expect(await saved(comment.uuid)).toMatchObject({ requested: true, reviewedVersion: first });
    const latestInsert = await submission(1);
    expect(await getReviewVersion(prisma, item)).toBe(latestInsert);
  });

  it("checks editor access against the project of the locked review target", async () => {
    const item = target("proposal", await world.newProposal([ideaUuid]));
    const privateProject = await db.project.create({ data: {
      companyUuid: world.companyUuid, name: "Private", visibility: "private", createdByUuid: world.outsider.actorUuid,
    } });
    await db.projectMember.create({ data: {
      companyUuid: world.companyUuid, projectUuid: privateProject.uuid, userUuid: world.outsider.actorUuid, role: "admin",
    } });
    await db.proposal.update({ where: { uuid: item.targetUuid }, data: { projectUuid: privateProject.uuid } });
    await expect(createComment({
      ...item, auth: world.person, authorType: "user", authorUuid: world.person.actorUuid,
      content: "VERDICT: FAIL", mayBeVerdict: true,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createComment({
      ...item, auth: world.person, authorType: "user", authorUuid: world.person.actorUuid, content: "Please review the proposal",
      reviewAnchor: { agentUuid: reviewer.actorUuid, sessionAnchorHint: `review:proposal:${item.targetUuid}`, expectedProjectUuid: world.projectUuid },
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.comment.count({ where: item })).toBe(0);
  });

  it("associates an implicit FAIL with the request and the version current at posting", async () => {
    const item = target("proposal", await world.newProposal([ideaUuid]));
    const requestUuid = await request(item, "earlier-version", 0);
    const comment = await post(item, reviewer, "VERDICT: FAIL");
    expect(await saved(comment.uuid)).toMatchObject({
      reviewRequestUuid: requestUuid, reviewedVersion: "earlier-version", currentVersionOnFail: await getReviewVersion(prisma, item),
    });
  });

  it("rejects foreign, mismatched and consumed request IDs atomically", async () => {
    const item = target("task", await task());
    const other = target("task", await task());
    const requestUuid = await request(item, null, 0);
    await expect(post(other, reviewer, "VERDICT: PASS", requestUuid)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(post(item, author, "VERDICT: PASS", requestUuid)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(post(item, reviewer, "Still working", requestUuid)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db.comment.count({ where: { companyUuid: world.companyUuid } })).toBe(0);
    await post(item, reviewer, "VERDICT: PASS", requestUuid);
    await expect(post(item, reviewer, "VERDICT: PASS", requestUuid)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db.comment.count({ where: { companyUuid: world.companyUuid } })).toBe(1);
  });

  it("prefers the managing Idea Team over the current task author's personal Team", async () => {
    await db.projectMember.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "editor",
    } });
    const outsideAgent = await db.agent.create({ data: {
      companyUuid: world.companyUuid, ownerUuid: world.outsider.actorUuid, name: "Other developer",
    } });
    for (const [ownerUuid, templateName] of [[world.person.actorUuid, "Orchestrator Team"], [world.outsider.actorUuid, "Developer Team"]]) {
      await db.projectAgentTeam.create({ data: { companyUuid: world.companyUuid, projectUuid: world.projectUuid, ownerUuid, templateName } });
    }
    const item = target("task", await task({ ideaUuid, assigneeUuid: outsideAgent.uuid }));
    expect(await reviewTeamFor(item)).toMatchObject({ templateName: "Developer Team" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: {
      assigneeType: "agent", assigneeUuid: author.actorUuid, assignedByType: "user",
      assignedByUuid: world.person.actorUuid, assignedAt: new Date(),
    } });
    expect(await reviewTeamFor(item)).toMatchObject({ templateName: "Orchestrator Team" });
  });
});
