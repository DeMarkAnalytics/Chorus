import { createHash, randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import { NextRequest } from "next/server";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("../../../messages/en.json");
  return { getTranslations: async (namespace: "reviewWarnings") => createTranslator({ locale: "en", messages, namespace }) };
});
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn() } }));

import { prisma } from "@/lib/prisma";
import { getReviewStatus } from "../review-status.service";
import { GET as readReviewStatusRoute } from "@/app/api/review-status/route";
import { POST as approveProposalRoute } from "@/app/api/proposals/[uuid]/approve/route";
import { PATCH as patchTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { registerAdminTools } from "@/mcp/tools/admin";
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

  const target = <T extends ReviewTargetType>(targetType: T, targetUuid: string) => ({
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

  describe("current review status and agent warnings", () => {
    const proposal = async (status = "draft") => {
      const uuid = await world.newProposal([ideaUuid], { status });
      await db.proposal.update({ where: { uuid }, data: { createdByType: "agent", createdByUuid: author.actorUuid } });
      return target("proposal", uuid);
    };
    const team = (reviewers = [reviewer.actorUuid]) => db.projectAgentTeam.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, ownerUuid: world.person.actorUuid,
      templateName: "Review Team", overrides: { review: reviewers },
    } });
    const status = (item: { targetType: "proposal" | "task"; targetUuid: string }) => getReviewStatus(world.person, item);
    const submit = async (uuid: string) => {
      await updateTask(uuid, { status: "to_verify" }, { actorType: "agent", actorUuid: author.actorUuid }, "in_progress");
    };

    it("keeps a draft PASS when submitted unchanged and drops it after edits", async () => {
      await team();
      const item = await proposal();
      await post(item, reviewer, "VERDICT: PASS WITH NOTES");
      await submitProposal(item.targetUuid, world.companyUuid, { actorType: "agent", actorUuid: author.actorUuid });
      expect(await status(item)).toEqual({ applies: true, state: "independent_pass" });
      expect(await db.activity.findFirst({ where: { ...item, action: "submitted" } }))
        .toMatchObject({ actorUuid: author.actorUuid });

      await db.proposal.update({ where: { uuid: item.targetUuid }, data: { description: "Changed work" } });
      expect(await status(item)).toEqual({ applies: true, state: "no_current_pass" });
    });

    it("keeps a delayed requested PASS and explicit FAIL tied to the requested version", async () => {
      await team();
      const item = await proposal();
      const version = await getReviewVersion(prisma, item);
      const oldPass = await request(item, version, 0);
      const oldFail = await request(item, version, 1);
      await db.proposal.update({ where: { uuid: item.targetUuid }, data: { description: "Changed during review" } });
      await post(item, reviewer, "VERDICT: PASS", oldPass);
      expect((await status(item)).state).toBe("no_current_pass");
      await post(item, world.person);
      await post(item, reviewer, "VERDICT: FAIL", oldFail);
      expect((await status(item)).state).toBe("independent_pass");
    });

    it("does not apply fresh verdicts from legacy requests without a proposal version", async () => {
      await team();
      const item = await proposal();
      const oldPass = await request(item, null, 0);
      const oldFail = await request(item, null, 1);
      await db.proposal.update({ where: { uuid: item.targetUuid }, data: { description: "Changed work" } });
      await submitProposal(item.targetUuid, world.companyUuid, { actorType: "agent", actorUuid: author.actorUuid });

      await post(item, reviewer, "VERDICT: PASS", oldPass);
      expect(await status(item)).toEqual({ applies: true, state: "no_current_pass" });
      await post(item, world.person);
      await post(item, reviewer, "VERDICT: FAIL", oldFail);
      expect(await status(item)).toEqual({ applies: true, state: "independent_pass" });
    });

    it("uses the current version on an implicit FAIL and allows a later self PASS", async () => {
      await team();
      const item = await proposal();
      await post(item, reviewer);
      await request(item, "earlier-version", 0);
      await post(item, reviewer, "VERDICT: FAIL");
      expect((await status(item)).state).toBe("no_current_pass");
      await post(item, author);
      expect((await status(item)).state).toBe("self_pass_only");
    });

    it("uses recorded verdict order when a later FAIL has an older timestamp", async () => {
      await team();
      const item = await proposal();
      await post(item, reviewer);
      const fail = await post(item, reviewer, "VERDICT: FAIL");
      const earlier = new Date("2026-01-01T00:00:00Z");
      await db.comment.update({ where: { uuid: fail.uuid }, data: { createdAt: earlier } });
      await db.reviewVerdict.update({ where: { commentUuid: fail.uuid }, data: { createdAt: earlier } });

      expect(await status(item)).toEqual({ applies: true, state: "no_current_pass" });
    });

    it("uses a versionless historical proposal verdict only if it follows the latest submission", async () => {
      await team();
      const item = await proposal();
      const comment = await post(item, reviewer);
      await db.reviewVerdict.update({ where: { commentUuid: comment.uuid }, data: {
        reviewedVersion: null, createdAt: new Date("2026-04-05T00:00:00Z"),
      } });
      const writeSubmission = (createdAt: string) => db.activity.create({ data: {
        ...item, projectUuid: world.projectUuid, action: "submitted", actorType: "agent", actorUuid: author.actorUuid,
        createdAt: new Date(createdAt),
      } });
      await writeSubmission("2026-04-04T00:00:00Z");
      expect((await status(item)).state).toBe("independent_pass");
      await writeSubmission("2026-04-06T00:00:00Z");
      expect((await status(item)).state).toBe("no_current_pass");
    });

    it("drops the earlier PASS on task resubmission", async () => {
      await team();
      const uuid = await task();
      const item = target("task", uuid);
      await submit(uuid);
      await post(item, reviewer);
      expect((await status(item)).state).toBe("independent_pass");
      await updateTask(uuid, { status: "in_progress" }, undefined, "to_verify");
      await submit(uuid);
      expect((await status(item)).state).toBe("no_current_pass");
    });

    it("uses only eligible non-author reviewers, even when offline, and keeps Team membership private", async () => {
      const item = await proposal();
      const binding = await team([author.actorUuid]);
      expect(await status(item)).toEqual({ applies: false, state: "no_current_pass" });
      await db.projectAgentTeam.update({ where: { uuid: binding.uuid }, data: { overrides: { review: [reviewer.actorUuid] } } });
      await db.projectMember.create({ data: {
        companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "viewer",
      } });
      expect(await getReviewStatus(world.outsider, item)).toEqual({ applies: true, state: "no_current_pass" });
    });

    async function manageIdea() {
      await db.idea.update({ where: { uuid: ideaUuid }, data: {
        assigneeType: "agent", assigneeUuid: author.actorUuid, assignedByType: "user",
        assignedByUuid: world.person.actorUuid, assignedAt: new Date(),
      } });
    }

    it("uses reviewer access rather than caller access to the Team's project", async () => {
      await team();
      await manageIdea();
      const item = await proposal();
      const destination = await world.newProject("Destination");
      await db.projectMember.create({ data: {
        companyUuid: world.companyUuid, projectUuid: destination, userUuid: world.outsider.actorUuid, role: "admin",
      } });
      // The destination must also have a Team binding for lineage lookup.
      await db.projectAgentTeam.create({ data: {
        companyUuid: world.companyUuid, projectUuid: destination, ownerUuid: world.outsider.actorUuid, templateName: "Destination Team",
      } });
      await db.proposal.update({ where: { uuid: item.targetUuid }, data: { projectUuid: destination } });
      expect(await getReviewStatus(world.outsider, item)).toEqual({ applies: true, state: "no_current_pass" });
      expect(await status(item)).toEqual({ applies: true, state: "no_current_pass" });
      const sourceOwnerMembership = { projectUuid: destination, userUuid: world.person.actorUuid };
      await db.projectMember.updateMany({ where: sourceOwnerMembership, data: { role: "viewer" } });
      expect(await status(item)).toEqual({ applies: false, state: "no_current_pass" });

      await db.projectMember.deleteMany({ where: sourceOwnerMembership });
      await db.projectMember.create({ data: {
        companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "viewer",
      } });
      expect(await getReviewStatus(world.outsider, item)).toEqual({ applies: false, state: "no_current_pass" });
    });

    it.each([true, false])("uses the new Idea when verifying and relinking via PATCH (link=%s)", async (link) => {
      await team();
      await manageIdea();
      const admin = await adminAgent(world);
      await db.projectMember.create({ data: {
        companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "editor",
      } });
      await db.agent.update({ where: { uuid: admin.actorUuid }, data: { ownerUuid: world.outsider.actorUuid } });
      state.auth = { ...admin, ownerUuid: world.outsider.actorUuid };
      const uuid = await task({ assigneeUuid: admin.actorUuid, ideaUuid: link ? null : ideaUuid });
      await submit(uuid);

      const reply = await callRoute(patchTaskRoute, { uuid }, { status: "done", ideaUuid: link ? ideaUuid : null }, "PATCH");
      expect(reply.status).toBe(200);
      expect(reply.body.data).toMatchObject({ status: "done", ideaUuid: link ? ideaUuid : null });
      const verified = await db.activity.findMany({ where: { targetUuid: uuid, action: "verified" }, select: { value: true } });
      if (link) {
        expect(reply.body.data.reviewWarning).toMatchObject({ code: "no_current_pass" });
        expect(verified).toMatchObject([{ value: { reviewWarning: "no_current_pass" } }]);
      } else {
        expect(reply.body.data).not.toHaveProperty("reviewWarning");
        expect(verified).toEqual([{ value: { onBehalfOf: expect.anything() } }]);
      }
    });

    it("maps the review states to the dialog notices", async () => {
      const item = await proposal();
      const query = new URLSearchParams({ targetType: "proposal", targetUuid: item.targetUuid });
      const read = async () => {
        const response = await readReviewStatusRoute(
          new NextRequest(`http://chorus.test/api/review-status?${query}`),
          { params: Promise.resolve({}) },
        );
        expect(response.status).toBe(200);
        return response.json();
      };

      state.auth = world.person;
      expect(await read()).toEqual({ success: true, data: null });
      await team();
      expect(await read()).toEqual({ success: true, data: "noPass" });
      await post(item, author);
      expect(await read()).toEqual({ success: true, data: "selfReview" });
      await post(item, reviewer);
      expect(await read()).toEqual({ success: true, data: null });
    });

    it("identifies an unknown PASS for the dialog and protects the review-status read", async () => {
      await team();
      const item = await proposal();
      const comment = await post(item, reviewer);
      await db.reviewVerdict.update({ where: { commentUuid: comment.uuid }, data: { relation: "unknown" } });
      const read = (targetUuid = item.targetUuid) => {
        const query = new URLSearchParams({ targetType: "proposal", targetUuid });
        return readReviewStatusRoute(
          new NextRequest(`http://chorus.test/api/review-status?${query}`),
          { params: Promise.resolve({}) },
        );
      };

      state.auth = null;
      expect((await read()).status).toBe(401);
      state.auth = world.outsider;
      const hidden = await read();
      const missing = await read(randomUUID());
      expect(hidden.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await hidden.json()).toEqual(await missing.json());
      state.auth = { ...reviewer, permissions: ["task:read"] };
      expect((await read()).status).toBe(403);
      state.auth = world.person;
      const response = await read();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, data: "unknownAuthor" });
    });

    it.each(["proposal MCP", "proposal REST", "task MCP", "task REST"] as const)(
      "returns and persists a non-blocking warning through %s",
      async (path) => {
        await team();
        const admin = await adminAgent(world);
        state.auth = admin;
        const isProposal = path.startsWith("proposal");
        const item = isProposal ? await proposal("pending")
          : target("task", await task({ assigneeUuid: admin.actorUuid }));
        if (!isProposal) await submit(item.targetUuid);
        const code = path === "proposal MCP" ? "self_pass_only" : "no_current_pass";
        if (code === "self_pass_only") await post(item, author);
        const { targetUuid: uuid } = item;
        const call = mcpTools((server) => registerAdminTools(server, admin)).call;
        let result;
        switch (path) {
          case "proposal MCP": {
            const reply = await call("chorus_admin_approve_proposal", { proposalUuid: uuid, reviewNote: "Approved" });
            expect(reply.isError).toBe(false);
            result = JSON.parse(reply.text);
            break;
          }
          case "task MCP": {
            const reply = await call("chorus_admin_verify_task", { taskUuid: uuid });
            expect(reply.isError).toBe(false);
            result = JSON.parse(reply.text);
            break;
          }
          case "proposal REST": {
            const reply = await callRoute(approveProposalRoute, { uuid }, { reviewNote: "Approved" });
            expect(reply.status).toBe(200);
            result = reply.body.data;
            break;
          }
          case "task REST": {
            const reply = await callRoute(patchTaskRoute, { uuid }, { status: "done" }, "PATCH");
            expect(reply.status).toBe(200);
            result = reply.body.data;
            break;
          }
        }
        expect(result).toMatchObject({
          status: isProposal ? "approved" : "done",
          reviewWarning: { code, message: expect.any(String) },
        });
        expect(await db.activity.findMany({ where: { ...item, action: isProposal ? "approved" : "verified" } }))
          .toMatchObject([{ actorUuid: admin.actorUuid, value: {
            reviewWarning: code, ...(isProposal && { reviewNote: "Approved" }),
          } }]);
      },
    );

    it.each(["person", "agent"] as const)("omits a warning on %s approval when appropriate", async (approver) => {
      await team();
      const item = await proposal("pending");
      if (approver === "agent") await post(item, reviewer);
      state.auth = approver === "agent" ? await adminAgent(world) : world.person;
      const reply = await callRoute(approveProposalRoute, { uuid: item.targetUuid }, {});
      expect(reply.status).toBe(200);
      expect(reply.body.data).not.toHaveProperty("reviewWarning");
      expect(await db.activity.findMany({ where: { ...item, action: "approved" }, select: { value: true } }))
        .toEqual([{ value: null }]);
    });
  });
});
