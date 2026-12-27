import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as AuthContext | null }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createCommentAction, deleteCommentAction, getCommentsAction } from "@/app/(dashboard)/projects/comment-actions";
import { moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { GET as getComments, POST as postComment } from "@/app/api/comments/route";
import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { createComment, createGeneratedTaskCommentInTx, storeExternalCommentInTx } from "@/services/comment.service";
import { callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { getReviewVersion } from "@/services/review-verdict.service";

describe("review verdicts through comment and submission entry points", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let stop: (() => Promise<void>) | undefined;
  let world: World;
  let developer: AgentAuthContext;
  let targetUuid: string;

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
    world = await createWorld(db);
    developer = await world.newAgent("Developer", ["developer_agent"]);
  }, 60_000);

  afterAll(() => stop?.());

  beforeEach(async () => {
    state.auth = world.person;
    targetUuid = await newTask();
  });

  async function newTask(fields: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
    const { companyUuid, projectUuid, person } = world;
    const { uuid } = await db.task.create({ data: {
      companyUuid, projectUuid, title: "Task", status: "in_progress", createdByUuid: person.actorUuid,
      assigneeType: "agent", assigneeUuid: developer.actorUuid, ...fields,
    } });
    return uuid;
  }

  const toolsFor = (auth: AgentAuthContext = developer) => mcpTools((server) => {
    registerDeveloperTools(server, auth);
    registerPublicTools(server, auth);
  });
  const target = () => ({ targetType: "task" as const, targetUuid });
  const scopedTarget = () => ({ ...target(), companyUuid: world.companyUuid });
  // The database fixture uses plain Prisma, while the application client adds query retries.
  const reviewVersion = () => getReviewVersion(db as unknown as ExtendedTransactionClient, scopedTarget());
  const verdicts = () => db.reviewVerdict.findMany({ where: scopedTarget() });

  it("stores one record per direct comment and passes review metadata through all readers", async () => {
    const agentReview = { verdict: "pass_with_notes", relation: "self", shownAsReviewer: true };
    const humanReview = { verdict: "fail", relation: "independent", shownAsReviewer: false };
    const tools = toolsFor();
    const added = await tools.call("chorus_add_comment", { ...target(), content: "VERDICT: FAIL\nVERDICT: PASS WITH NOTES — check the docs" });
    expect(added.isError).toBe(false);
    const agentComment = {
      uuid: JSON.parse(added.text).uuid,
      author: { type: "agent", uuid: developer.actorUuid, name: "Developer" },
      review: agentReview,
    };

    const posted = await callRoute(postComment, {}, { ...target(), content: "VERDICT: FAIL" });
    expect(posted).toMatchObject({ status: 200, body: { data: { review: humanReview } } });
    const restComment = {
      uuid: posted.body.data.uuid,
      author: { type: "user", uuid: world.person.actorUuid, name: "person" },
      review: humanReview,
    };

    const written = await createCommentAction("task", targetUuid, "VERDICT: PASS");
    expect(written).toMatchObject({ success: true, comment: {
      author: restComment.author, review: { ...humanReview, verdict: "pass" },
    } });
    if (!written.success) throw new Error(written.error);
    const uiComment = { ...restComment, uuid: written.comment.uuid, review: { ...humanReview, verdict: "pass" } };
    const expected = expect.arrayContaining([agentComment, restComment, uiComment].map(({ author, ...comment }) =>
      expect.objectContaining({ ...comment, author: expect.objectContaining(author) })));

    const listed = await tools.call("chorus_get_comments", target());
    expect(listed.isError).toBe(false);
    expect(JSON.parse(listed.text).comments).toEqual(expected);
    const query = new URLSearchParams(target());
    const restRead = async (suffix = "") => (await getComments(new NextRequest(`http://chorus.test/api/comments?${query}${suffix}`), { params: Promise.resolve({}) })).json();
    expect((await restRead()).data).toEqual(expected);
    expect((await restRead("&limit=10")).data.comments).toEqual(expected);
    expect(await getCommentsAction("task", targetUuid)).toMatchObject({ success: true, comments: expected });
    expect(await verdicts()).toHaveLength(3);

    expect(await deleteCommentAction(agentComment.uuid)).toEqual({ success: true });
    expect(await db.comment.count({ where: { uuid: agentComment.uuid } })).toBe(0);
    expect(await verdicts()).toHaveLength(2);
  });

  it("rolls the comment back when an explicitly named review request is unavailable", async () => {
    await expect(createComment({
      ...scopedTarget(), authorType: "agent", authorUuid: developer.actorUuid,
      content: "VERDICT: PASS", mayBeVerdict: true, reviewRequestUuid: randomUUID(),
    })).rejects.toThrow("Review request is unavailable");
    expect(await db.comment.count({ where: scopedTarget() })).toBe(0);
    expect(await verdicts()).toHaveLength(0);
  });

  it("keeps verdict text in reports, generated comments, and relayed comments from becoming a review", async () => {
    const content = "VERDICT: FAIL";
    const { projectUuid, person } = world;
    const reported = await toolsFor().call("chorus_report_work", { taskUuid: targetUuid, report: content });
    expect(reported.isError).toBe(false);
    const fields = { companyUuid: world.companyUuid, targetUuid, authorType: "user" as const, authorUuid: person.actorUuid, content };
    await db.$transaction(async (tx) => {
      const client = tx as unknown as ExtendedTransactionClient;
      await createGeneratedTaskCommentInTx(client, fields, projectUuid);
      await storeExternalCommentInTx(client, { ...fields, targetType: "task" }, projectUuid);
    });
    const comments = await getCommentsAction("task", targetUuid);
    expect(comments).toMatchObject({ success: true, total: 3 });
    if (!comments.success) throw new Error(comments.error);
    for (const comment of comments.comments) {
      expect(comment.content).toBe(content);
      expect(comment).not.toHaveProperty("review");
    }
    expect(await verdicts()).toHaveLength(0);
  });

  it("keeps a structured request's note from becoming a verdict and associates the answer with that request", async () => {
    const { companyUuid, person } = world;
    const reviewer = await world.newAgent("Reviewer", ["developer_agent"]);
    const place = { companyUuid, agentUuid: reviewer.actorUuid, host: "review-host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
    const ideaUuid = await world.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: developer.actorUuid } });
    targetUuid = await newTask({ ideaUuid });
    const submitted = await toolsFor().call("chorus_submit_for_verify", { taskUuid: targetUuid });
    expect(submitted.isError).toBe(false);
    const version = await reviewVersion();
    expect(version).toEqual(expect.any(String));

    // A presentation failure after commit must keep the confirmed queue receipt.
    const count = vi.fn().mockRejectedValue(new Error("Notification count unavailable"));
    state.db = db.$extends({ query: { notification: { count } } });
    let requested;
    try {
      requested = await toolsFor().call("chorus_request_review", {
        ...target(), reviewerUuid: reviewer.actorUuid, round: 1, note: "VERDICT: FAIL",
      });
    } finally {
      state.db = db;
    }
    expect(count).toHaveBeenCalled();
    expect(requested.isError, requested.text).toBe(false);
    const { commentUuid, reviewRequestUuid } = JSON.parse(requested.text);
    expect(await db.comment.findUniqueOrThrow({ where: { uuid: commentUuid } })).toMatchObject({
      authorUuid: developer.actorUuid, content: expect.stringContaining("\nVERDICT: FAIL"),
    });
    expect(await verdicts()).toHaveLength(0);

    const added = await toolsFor(reviewer).call("chorus_add_comment", {
      ...target(), content: "VERDICT: PASS", reviewRequestUuid,
    });
    expect(added.isError, added.text).toBe(false);
    expect(await verdicts()).toMatchObject([{
      reviewRequestUuid, reviewedVersion: version, requested: true,
      startedByUuid: reviewer.actorUuid, verdict: "pass", relation: "independent",
    }]);
    state.auth = person;
    expect(await getCommentsAction("task", targetUuid)).toMatchObject({
      success: true, comments: expect.arrayContaining([expect.objectContaining({
        uuid: JSON.parse(added.text).uuid, author: expect.objectContaining({ uuid: reviewer.actorUuid }),
        review: { verdict: "pass", relation: "independent", shownAsReviewer: false },
      })]),
    });
  });

  it("rolls back a wake if recording its request fails and keeps other recipients' notifications", async () => {
    const { companyUuid, person } = world;
    const reviewer = await world.newAgent("Other reviewer", ["developer_agent"]);
    const place = { companyUuid, agentUuid: reviewer.actorUuid, host: "other-review-host", cwd: "/work" };
    const { uuid: agentInstanceUuid } = await db.agentInstance.create({ data: place });
    await db.daemonConnection.create({ data: { ...place, agentInstanceUuid, clientType: "claude_code", status: "online" } });
    const ideaUuid = await world.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: developer.actorUuid } });
    targetUuid = await newTask({ ideaUuid });
    // The request is stored with its comment. The wake adds its turn to it, which this refuses.
    await db.$executeRaw`ALTER TABLE "Activity" ADD CONSTRAINT "fixture_reject_review_turn" CHECK (action <> 'review_requested' OR value->'turnUuid' IS NULL) NOT VALID`;
    try {
      const response = await toolsFor().call("chorus_request_review", {
        ...target(), reviewerUuid: reviewer.actorUuid, round: 1, note: `@[Owner](user:${person.actorUuid})`,
      });
      expect(response).toMatchObject({ isError: true, text: expect.stringContaining("no review wake was queued") });
      expect(await db.daemonSessionTurn.count({ where: { session: { agentUuid: reviewer.actorUuid } } })).toBe(0);
      const requests = await db.activity.findMany({ where: { ...scopedTarget(), action: "review_requested" } });
      expect(requests).toMatchObject([{ value: { reviewerUuid: reviewer.actorUuid, delivered: false } }]);
      expect(await db.notification.count({ where: { companyUuid, entityUuid: targetUuid, recipientUuid: person.actorUuid } })).toBe(1);
      expect(await db.comment.count({ where: scopedTarget() })).toBe(1);
      // A request that was not delivered can't be answered.
      await expect(toolsFor(reviewer).call("chorus_add_comment", { ...target(), content: "VERDICT: PASS", reviewRequestUuid: requests[0].uuid }))
        .rejects.toThrow("Review request is unavailable");
    } finally {
      await db.$executeRaw`ALTER TABLE "Activity" DROP CONSTRAINT "fixture_reject_review_turn"`;
    }
  });

  it("posts nothing when the request can't be stored", async () => {
    const reviewer = await world.newAgent("Third reviewer", ["developer_agent"]);
    const ideaUuid = await world.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: developer.actorUuid } });
    targetUuid = await newTask({ ideaUuid });
    await db.$executeRaw`ALTER TABLE "Activity" ADD CONSTRAINT "fixture_reject_review_requested" CHECK (action <> 'review_requested') NOT VALID`;
    try {
      await expect(toolsFor().call("chorus_request_review", {
        ...target(), reviewerUuid: reviewer.actorUuid, round: 1, note: `@[Owner](user:${world.person.actorUuid})`,
      })).rejects.toThrow("fixture_reject_review_requested");
      expect(await db.comment.count({ where: scopedTarget() })).toBe(0);
      expect(await db.notification.count({ where: { companyUuid: world.companyUuid, entityUuid: targetUuid } })).toBe(0);
    } finally {
      await db.$executeRaw`ALTER TABLE "Activity" DROP CONSTRAINT "fixture_reject_review_requested"`;
    }
  });

  it("records a new submission version through MCP, the dashboard board and REST", async () => {
    const tools = toolsFor();
    const call = (name: string, fields: Record<string, unknown> = {}) => tools.call(name, { taskUuid: targetUuid, ...fields });
    const paths = [
      async () => expect(await call("chorus_submit_for_verify")).toMatchObject({ isError: false }),
      async () => expect(await call("chorus_report_work", { status: "to_verify", report: "Updated" })).toMatchObject({ isError: false }),
      async () => expect(await moveTaskToColumnAction(targetUuid, "to_verify", world.projectUuid)).toMatchObject({ success: true }),
      async () => expect(await callRoute(patchTask, { uuid: targetUuid }, { status: "to_verify" }, "PATCH")).toMatchObject({ status: 200 }),
      async () => expect(await call("chorus_update_task", { status: "to_verify" })).toMatchObject({ isError: false }),
    ];
    expect(await reviewVersion()).toBeNull();
    let previous: string | null = null;
    for (const submit of paths) {
      if (previous !== null) {
        expect(await moveTaskToColumnAction(targetUuid, "in_progress", world.projectUuid)).toMatchObject({ success: true });
        expect(await reviewVersion()).toBe(previous);
      }
      await submit();
      expect(await db.task.findUniqueOrThrow({ where: { uuid: targetUuid } })).toMatchObject({ status: "to_verify" });
      const submission = await db.activity.findFirstOrThrow({
        where: { ...scopedTarget(), action: "execution_started", value: { path: ["to"], equals: "to_verify" } },
        orderBy: { id: "desc" },
      });
      expect(submission.value).toEqual({ from: "in_progress", to: "to_verify" });
      expect(submission.uuid).not.toBe(previous);
      expect(await reviewVersion()).toBe(submission.uuid);
      const comment = await tools.call("chorus_add_comment", { ...target(), content: "VERDICT: PASS" });
      expect(await db.reviewVerdict.findUniqueOrThrow({ where: { commentUuid: JSON.parse(comment.text).uuid } }))
        .toMatchObject({ reviewedVersion: submission.uuid });
      previous = submission.uuid;
    }

    // A board refresh or repeated drop in the same column is not a submission.
    expect(await moveTaskToColumnAction(targetUuid, "to_verify", world.projectUuid)).toMatchObject({ success: true });
    expect(await reviewVersion()).toBe(previous);
  });
});
