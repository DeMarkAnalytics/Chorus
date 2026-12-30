import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, mockCreateComment, mockCreateActivityInTx, mockDirectIdea, mockFilter, mockDelegate, mockPicker, mockVerdicts } = vi.hoisted(() => ({
  mockPrisma: {
    task: { findFirst: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    proposal: { findFirst: vi.fn() },
    idea: { findFirst: vi.fn() },
    agent: { findFirst: vi.fn() },
    agentInstance: { findFirst: vi.fn() },
    daemonSessionTurn: { findFirst: vi.fn() },
  },
  mockCreateComment: vi.fn(),
  mockCreateActivityInTx: vi.fn(),
  mockDirectIdea: vi.fn(),
  mockFilter: vi.fn(),
  mockDelegate: vi.fn(),
  mockPicker: { reviewRequestsOf: vi.fn(), reviewCandidates: vi.fn(), pickReviewer: vi.fn() },
  mockVerdicts: { getReviewVersion: vi.fn(), lockReviewTarget: vi.fn(), resolveWorkAuthors: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/services/comment.service", () => ({ createComment: mockCreateComment }));
vi.mock("@/services/activity.service", () => ({ createActivityInTx: mockCreateActivityInTx }));
vi.mock("@/services/lineage.service", () => ({ resolveDirectIdeaUuid: mockDirectIdea }));
vi.mock("@/services/project-access.service", () => ({ filterRecipientsByProjectAccess: mockFilter }));
vi.mock("@/services/idea-team.service", () => ({ getIdeaTeamProductDelegate: mockDelegate }));
vi.mock("@/services/mention.service", () => ({
  enrichAgentLiveness: vi.fn(async (_companyUuid: string, agents: { online?: boolean }[]) => { for (const agent of agents) agent.online = true; }),
}));
vi.mock("@/services/review-picker.service", () => mockPicker);
vi.mock("@/services/review-verdict.service", () => mockVerdicts);
// No work on a shared branch. review-routing.database.test.ts covers that with the real service.
vi.mock("@/services/pull-request-review.service", () => ({ getReviewScope: async () => null, listReviewGroups: async () => [] }));

import { requestReview, ReviewRequestError } from "@/services/review-request.service";

const COMPANY = "c0000000-0000-0000-0000-000000000000";
const PROJECT = "p0000000-0000-0000-0000-000000000000";
const IDEA = "i0000000-0000-0000-0000-000000000000";
const TASK = "t0000000-0000-0000-0000-000000000000";
const ORCH = "o0000000-0000-0000-0000-000000000000";
const DEV = "d0000000-0000-0000-0000-000000000000";
const PRODUCT = "a0000000-0000-0000-0000-000000000000";
const REVIEWER = "e0000000-0000-0000-0000-000000000000";
const names: Record<string, string> = { [ORCH]: "Clay", [DEV]: "Leo", [PRODUCT]: "Pam", [REVIEWER]: "Rex" };

const base = { companyUuid: COMPANY, actorUuid: ORCH, targetType: "task" as const, targetUuid: TASK, reviewerUuid: REVIEWER, round: 1 };

/** The request is stored with its comment, and the wake adds its turn. Both run here, as createComment runs them. */
function createCommentWith(wake: "queued" | { turnUuid: string | null; sessionId: string | null } | null, uuid = "comment-1") {
  return async ({ reviewAnchor }: Pick<import("../comment.service").CommentCreateParams, "reviewAnchor">) => {
    const tx = mockPrisma as unknown as import("@/lib/prisma").ExtendedTransactionClient;
    (await reviewAnchor!.recordRequestInTx!(tx, uuid))();
    const dispatch = wake === "queued" ? { turnUuid: "turn-1", sessionId: reviewAnchor!.sessionAnchorHint } : wake;
    const { turnUuid, sessionId } = dispatch ?? {};
    if (turnUuid && sessionId) (await reviewAnchor!.recordWakeInTx!(tx, { turnUuid, sessionId, commentUuid: uuid }))();
    return { uuid, reviewDispatch: dispatch };
  };
}
/** The fields that calls added to stored requests, in order. */
const patches = () => mockPrisma.$executeRaw.mock.calls.map(([, patch]) => JSON.parse(patch as string));

beforeEach(() => {
  vi.clearAllMocks();
  mockVerdicts.getReviewVersion.mockResolvedValue("submission-1");
  mockVerdicts.lockReviewTarget.mockResolvedValue(PROJECT);
  mockVerdicts.resolveWorkAuthors.mockResolvedValue([{ type: "agent", uuid: DEV }]);
  mockPicker.reviewRequestsOf.mockResolvedValue([]);
  mockPrisma.$executeRaw.mockResolvedValue(1);
  mockPrisma.daemonSessionTurn.findFirst.mockResolvedValue({ status: "running" });
  mockPrisma.task.findFirst.mockResolvedValue({ projectUuid: PROJECT, title: "T1", assigneeType: "agent", assigneeUuid: DEV });
  mockPrisma.proposal.findFirst.mockResolvedValue({ projectUuid: PROJECT, title: "P1" });
  mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT, title: "I1", assigneeType: "agent", assigneeUuid: ORCH });
  mockPrisma.agent.findFirst.mockImplementation(async ({ where }: { where: { uuid: string } }) =>
    names[where.uuid] ? { uuid: where.uuid, name: names[where.uuid] } : null);
  mockDirectIdea.mockResolvedValue(IDEA);
  mockFilter.mockImplementation(async (_c: string, _p: string, r: unknown[]) => r);
  mockCreateActivityInTx.mockResolvedValue({ publish: vi.fn() });
  mockCreateComment.mockImplementation(createCommentWith("queued"));
  mockDelegate.mockResolvedValue(null);
});

describe("requestReview", () => {
  it("posts the rendered envelope and anchors only the named reviewer", async () => {
    const result = await requestReview({ ...base, note: "Check AC-1." });
    if (result.decision !== "requested") throw new Error("expected a request");
    const call = mockCreateComment.mock.calls[0][0];
    expect(call.content.split("\n")[0]).toBe("Team review request — task, round 1");
    expect(call.content).toContain(`Reviewer: @[Rex](agent:${REVIEWER})`);
    expect(call.content).toContain(`PASS / PASS WITH NOTES: Clay (agent ${ORCH})`);
    expect(call.content).toContain(`FAIL: Leo (agent ${DEV}), the task developer`);
    expect(call.content).toContain(`Review request ID: ${result.reviewRequestUuid}`);
    expect(call.content).toContain("Check AC-1.");
    expect(call.reviewAnchor).toMatchObject({ agentUuid: REVIEWER, sessionAnchorHint: `review:task:${TASK}` });
    expect(mockCreateActivityInTx).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      uuid: result.reviewRequestUuid,
      action: "review_requested", value: { kind: "task", round: 1, reviewerUuid: REVIEWER, reviewedVersion: "submission-1", commentUuid: "comment-1" },
    }));
    expect(result).toMatchObject({ decision: "requested", commentUuid: "comment-1", sessionId: `review:task:${TASK}` });
  });

  it.each([["proposal", "proposal", "review:proposal:"], ["idea", "code", "review:idea:"]] as const)(
    "maps %s targets to the %s envelope", async (targetType, kind, prefix) => {
      await requestReview({ ...base, targetType, targetUuid: IDEA, round: 2 });
      const call = mockCreateComment.mock.calls[0][0];
      expect(call.content.split("\n")[0]).toBe(`Team review request — ${kind}, round 2`);
      expect(call.reviewAnchor.sessionAnchorHint).toBe(`${prefix}${IDEA}`);
    });

  it("resolves an agent_instance task assignee to its logical developer", async () => {
    mockPrisma.task.findFirst.mockResolvedValue({ projectUuid: PROJECT, title: "T1", assigneeType: "agent_instance", assigneeUuid: "inst-1" });
    mockPrisma.agentInstance.findFirst.mockResolvedValue({ agentUuid: DEV });
    await requestReview(base);
    expect(mockCreateComment.mock.calls[0][0].content).toContain(`FAIL: Leo (agent ${DEV})`);
  });

  it.each([
    ["round 0", { round: 0 }, "round must be an integer from 1 to 3"],
    ["round 1.5", { round: 1.5 }, "round must be an integer from 1 to 3"],
    ["round 4", { round: 4 }, "round 4 is over the limit of 3 review rounds; stop the review loop and ask a person to decide"],
    ["round 4 without a reviewer", { round: 4, reviewerUuid: undefined }, "ask a person to decide"],
    ["self review", { reviewerUuid: ORCH }, "different agent"],
    ["unknown reviewer", { reviewerUuid: "x0000000-0000-0000-0000-000000000000" }, "reviewer agent"],
    ["a reviewer who is an author", { reviewerUuid: DEV }, "reviewer Leo is an author of this task"],
  ])("rejects %s visibly without posting", async (_label, patch, message) => {
    await expect(requestReview({ ...base, ...patch })).rejects.toThrow(message);
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it("rejects unknown targets, targets without Idea lineage, and reviewers without project access", async () => {
    mockPrisma.task.findFirst.mockResolvedValueOnce(null);
    await expect(requestReview(base)).rejects.toBeInstanceOf(ReviewRequestError);
    mockDirectIdea.mockResolvedValueOnce(null);
    await expect(requestReview(base)).rejects.toThrow("no direct Idea");
    mockFilter.mockResolvedValueOnce([]);
    await expect(requestReview(base)).rejects.toThrow("no access");
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it("sends a delegated proposal FAIL to the current product delegate", async () => {
    mockDelegate.mockResolvedValue(PRODUCT);
    await requestReview({ ...base, targetType: "proposal", targetUuid: "prop-1" });
    expect(mockCreateComment.mock.calls[0][0].content).toContain(`FAIL: Pam (agent ${PRODUCT}), the product delegate`);
  });

  it("sends an undelegated proposal FAIL to the orchestrator", async () => {
    await requestReview({ ...base, targetType: "proposal", targetUuid: "prop-1" });
    expect(mockCreateComment.mock.calls[0][0].content).toContain(`FAIL: Clay (agent ${ORCH}), the orchestrator`);
  });

  it("rejects unresolved recipients instead of inventing them", async () => {
    mockPrisma.idea.findFirst.mockResolvedValueOnce({ projectUuid: PROJECT, title: "I1", assigneeType: null, assigneeUuid: null });
    await expect(requestReview(base)).rejects.toThrow("no agent orchestrator");
    mockPrisma.task.findFirst.mockResolvedValueOnce({ projectUuid: PROJECT, title: "T1", assigneeType: null, assigneeUuid: null });
    await expect(requestReview(base)).rejects.toThrow("no agent developer");
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it("never reports success when the reviewer was not notified, and stores the request as not delivered", async () => {
    mockCreateComment.mockImplementation(createCommentWith(null, "comment-2"));
    await expect(requestReview(base)).rejects.toThrow("could not be notified");
    expect(patches()).toEqual([{ delivered: false }]);
  });

  it.each([
    ["the wake bridge failed (no turn)", { turnUuid: null, sessionId: null }],
    ["the reviewer is offline / notify-only (no turn)", { turnUuid: null, sessionId: null }],
    ["the turn landed on another session", { turnUuid: "turn-x", sessionId: `task:${TASK}` }],
  ])("rejects visibly when %s", async (_label, dispatch) => {
    mockCreateComment.mockImplementation(async (params) => ({ ...await createCommentWith(null, "comment-3")(params), reviewDispatch: dispatch }));
    await expect(requestReview(base)).rejects.toThrow("no review wake was queued");
    expect(patches()).toEqual([{ delivered: false }]);
  });

  it("returns the queued review turn on success and stores it on the request", async () => {
    await expect(requestReview(base)).resolves.toMatchObject({ turnUuid: "turn-1", sessionId: `review:task:${TASK}` });
    expect(patches()).toEqual([{ sessionId: `review:task:${TASK}`, turnUuid: "turn-1" }]);
  });

  it("refuses a wake on another session or for a target that moved, without storing the turn", async () => {
    const wake = async (sessionId: string) => {
      let recordWake: NonNullable<import("../mention.service").ReviewAnchor["recordWakeInTx"]> | undefined;
      mockCreateComment.mockImplementationOnce(async ({ reviewAnchor }) => {
        recordWake = reviewAnchor.recordWakeInTx;
        return { uuid: "comment-1", reviewDispatch: { turnUuid: "turn-1", sessionId: reviewAnchor.sessionAnchorHint } };
      });
      await requestReview(base);
      return recordWake!(mockPrisma as unknown as import("@/lib/prisma").ExtendedTransactionClient, { turnUuid: "turn-1", sessionId, commentUuid: "comment-1" });
    };
    await expect(wake(`task:${TASK}`)).rejects.toThrow("unexpected session");
    mockVerdicts.lockReviewTarget.mockResolvedValueOnce("another-project");
    await expect(wake(`review:task:${TASK}`)).rejects.toThrow("moved during dispatch");
    expect(patches()).toEqual([]);
  });

  it("stores the request as not delivered when posting fails after the request was stored", async () => {
    mockCreateComment.mockImplementation(async (params) => {
      await createCommentWith(null)(params);
      throw new Error("mention delivery broke");
    });
    await expect(requestReview(base)).rejects.toThrow("mention delivery broke");
    expect(patches()).toEqual([{ delivered: false }]);
    mockPrisma.$executeRaw.mockClear();
    mockCreateComment.mockRejectedValue(new Error("comment was not stored"));
    await expect(requestReview(base)).rejects.toThrow("comment was not stored");
    expect(patches()).toEqual([]);
  });

  it("decides again when another call stored a request first, and gives up after three tries", async () => {
    const theirs = {
      uuid: "theirs", round: 1, reviewedVersion: "submission-1", reviewerUuid: REVIEWER, commentUuid: "their-comment",
      sessionId: `review:task:${TASK}`, turnUuid: "their-turn", createdAt: new Date(), delivered: true, open: true, branch: null, reviewKind: null,
    };
    // Each try looks twice: before it posts, and again under the lock of the item.
    mockPicker.reviewRequestsOf.mockResolvedValueOnce([]).mockResolvedValueOnce([theirs]).mockResolvedValue([theirs]);
    mockVerdicts.resolveWorkAuthors.mockResolvedValue([]);
    await expect(requestReview(base)).resolves.toMatchObject({ decision: "requested", reviewRequestUuid: "theirs", commentUuid: "their-comment" });
    expect(mockCreateActivityInTx).not.toHaveBeenCalled();

    let lookups = 0;
    mockPicker.reviewRequestsOf.mockImplementation(async () => (lookups++ % 2 ? [{ ...theirs, uuid: `theirs-${lookups}`, round: 2 }] : []));
    await expect(requestReview(base)).rejects.toThrow("kept arriving at the same moment");
    expect(lookups).toBe(6);
    expect(mockCreateActivityInTx).not.toHaveBeenCalled();
  });

  describe("a request whose wake is late or lost", () => {
    const stored = (uuid: string, turnUuid: string | null) => ({
      uuid, round: 1, reviewedVersion: "submission-1", reviewerUuid: REVIEWER, commentUuid: `comment-${uuid}`,
      sessionId: turnUuid && `review:task:${TASK}`, turnUuid, createdAt: new Date(Date.now() - 60_000), delivered: true, open: true, branch: null, reviewKind: null,
    });
    beforeEach(() => mockVerdicts.resolveWorkAuthors.mockResolvedValue([]));

    it("retires a request that was never sent as not delivered, and posts a new one", async () => {
      mockPicker.reviewRequestsOf.mockResolvedValue([stored("stalled", null)]);
      await expect(requestReview(base)).resolves.toMatchObject({ decision: "requested", commentUuid: "comment-1", turnUuid: "turn-1" });
      expect(patches()).toEqual([{ delivered: false }, { sessionId: `review:task:${TASK}`, turnUuid: "turn-1" }]);
      expect(mockPrisma.$executeRaw.mock.calls[0][3]).toEqual(["stalled"]);
    });

    it("decides again when the request got its wake turn after all", async () => {
      mockPicker.reviewRequestsOf.mockResolvedValueOnce([stored("stalled", null)]).mockResolvedValue([stored("stalled", "late-turn")]);
      await expect(requestReview(base)).resolves.toMatchObject({ decision: "requested", reviewRequestUuid: "stalled", turnUuid: "late-turn" });
      expect(mockCreateActivityInTx).not.toHaveBeenCalled();
      expect(patches()).toEqual([]);
    });

    it("does not wake the reviewer of a request that another call retired, and decides again", async () => {
      // The wake finds its request retired: nothing is stored on it.
      mockPrisma.$executeRaw.mockResolvedValueOnce(0);
      mockPicker.reviewRequestsOf.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([stored("theirs", "their-turn")]);
      await expect(requestReview(base)).resolves.toMatchObject({ decision: "requested", reviewRequestUuid: "theirs", turnUuid: "their-turn" });
      expect(mockCreateComment).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);

      // The same when the comment service reports the refused wake as no wake.
      mockPrisma.$executeRaw.mockResolvedValueOnce(0);
      mockPicker.reviewRequestsOf.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([stored("theirs", "their-turn")]);
      mockCreateComment.mockImplementationOnce(async (params) => {
        const tx = mockPrisma as unknown as import("@/lib/prisma").ExtendedTransactionClient;
        (await params.reviewAnchor!.recordRequestInTx!(tx, "comment-2"))();
        await params.reviewAnchor!.recordWakeInTx!(tx, { turnUuid: "turn-2", sessionId: params.reviewAnchor!.sessionAnchorHint, commentUuid: "comment-2" }).catch(() => {});
        return { uuid: "comment-2", reviewDispatch: { turnUuid: null, sessionId: null } };
      });
      await expect(requestReview(base)).resolves.toMatchObject({ decision: "requested", reviewRequestUuid: "theirs" });
      expect(patches()).toHaveLength(2);
    });
  });

  it("replaces only the requests it has seen before it answers self_review", async () => {
    const request = (uuid: string) => ({
      uuid, round: 1, reviewedVersion: "submission-1", reviewerUuid: REVIEWER, commentUuid: `comment-${uuid}`,
      sessionId: `review:task:${TASK}`, turnUuid: `turn-${uuid}`, createdAt: new Date(), delivered: true, open: true, branch: null, reviewKind: null,
    });
    mockPrisma.$transaction.mockImplementation(async (run: (tx: unknown) => Promise<void>) => run(mockPrisma));
    mockPicker.reviewCandidates.mockResolvedValue({ candidates: [], reason: "offline" });
    // First try: another call stored a request between the look and the lock. Second try: nothing new.
    mockPicker.reviewRequestsOf
      .mockResolvedValueOnce([request("old")]).mockResolvedValueOnce([request("new"), request("old")])
      .mockResolvedValue([request("new"), request("old")]);
    await expect(requestReview({ ...base, reviewerUuid: undefined })).resolves.toEqual({ decision: "self_review", reason: "offline" });
    expect(mockPicker.reviewRequestsOf).toHaveBeenCalledTimes(4);
    expect(mockVerdicts.lockReviewTarget).toHaveBeenCalledTimes(2);
    expect(patches()).toEqual([{ replaced: true }]);
    expect(mockPrisma.$executeRaw.mock.calls[0][3]).toEqual(["new", "old"]);
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it("answers self_review for an item without an idea, and for a reviewer that could not be woken", async () => {
    mockDirectIdea.mockResolvedValueOnce(null);
    await expect(requestReview({ ...base, reviewerUuid: undefined })).resolves.toEqual({ decision: "self_review", reason: "no_idea" });
    expect(mockPicker.reviewCandidates).not.toHaveBeenCalled();

    mockPicker.reviewCandidates.mockResolvedValue({ candidates: [{ agentUuid: REVIEWER, agentName: "Rex" }], reason: null });
    mockPicker.pickReviewer.mockImplementation(async (_target, candidates) => candidates[0]);
    mockCreateComment.mockImplementation(createCommentWith({ turnUuid: null, sessionId: null }));
    await expect(requestReview({ ...base, reviewerUuid: undefined })).resolves.toEqual({ decision: "self_review", reason: "not_delivered" });
    expect(mockPicker.reviewCandidates).toHaveBeenCalledWith({ companyUuid: COMPANY, targetType: "task", targetUuid: TASK }, { projectUuid: PROJECT, callerUuid: ORCH });
    expect(patches()).toEqual([{ delivered: false }]);
  });
});
