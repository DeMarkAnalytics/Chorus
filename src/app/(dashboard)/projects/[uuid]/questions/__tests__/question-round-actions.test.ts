import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { type: "user", companyUuid: "c", actorUuid: "u" } as null | Record<string, string>,
  denyEntity: vi.fn(async () => null as null | { success: false; error: string }),
  denyProject: vi.fn(async () => null as null | { success: false; error: string }),
  roundFindFirst: vi.fn(),
  answerRound: vi.fn(),
  resolveRound: vi.fn(),
  withdrawRound: vi.fn(),
  getQuestionState: vi.fn(),
  listOpen: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: vi.fn(async () => mocks.auth) }));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: mocks.denyEntity,
  denyUnlessProjectAccess: mocks.denyProject,
}));
vi.mock("@/lib/prisma", () => ({ prisma: { questionRound: { findFirst: mocks.roundFindFirst } } }));
vi.mock("@/services/project-access.service", () => ({ resolveEntityProjectUuid: vi.fn(async () => "p") }));
vi.mock("@/services/question-round-gate", () => ({ listOpenRoundTargetUuids: mocks.listOpen }));
vi.mock("@/services/question-round.service", async () => {
  class QuestionRoundError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return {
    QuestionRoundError,
    answerRound: mocks.answerRound,
    resolveRound: mocks.resolveRound,
    withdrawRound: mocks.withdrawRound,
    getQuestionState: mocks.getQuestionState,
  };
});

import {
  answerQuestionRoundAction,
  getOpenQuestionTargetsAction,
  getQuestionRoundsAction,
  resolveQuestionRoundAction,
  withdrawQuestionRoundAction,
} from "../question-round-actions";
import { QuestionRoundError } from "@/services/question-round.service";

const ANSWERS = [{ questionId: "q1", selectedOptionId: "a", customText: null }];

describe("question round server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth = { type: "user", companyUuid: "c", actorUuid: "u" };
    mocks.roundFindFirst.mockResolvedValue({ uuid: "r1" });
  });

  it("loads a task's rounds for a viewer and returns the viewer identity", async () => {
    mocks.getQuestionState.mockResolvedValue({ open: true, pendingRoundUuid: "r1", rounds: [] });
    expect(await getQuestionRoundsAction("task", "t1")).toEqual({
      success: true, data: { open: true, pendingRoundUuid: "r1", rounds: [], viewer: { type: "user", uuid: "u" } },
    });
    expect(mocks.denyEntity).toHaveBeenCalledWith(mocks.auth, "task", "t1", "viewer");
    expect(mocks.getQuestionState).toHaveBeenCalledWith({ companyUuid: "c", targetType: "task", targetUuid: "t1" });
  });

  it.each([
    ["get", () => getQuestionRoundsAction("idea" as never, "i1")],
    ["answer", () => answerQuestionRoundAction("idea" as never, "i1", "r1", ANSWERS)],
    ["resolve", () => resolveQuestionRoundAction("idea" as never, "i1", "r1")],
    ["withdraw", () => withdrawQuestionRoundAction("bogus" as never, "x", "r1")],
  ])("%s refuses Idea and unknown targets", async (_name, act) => {
    expect(await act()).toEqual({ success: false, code: "INVALID_TARGET", error: "Invalid target type" });
    expect(mocks.denyEntity).not.toHaveBeenCalled();
  });

  it.each([
    ["get", () => getQuestionRoundsAction("task", "t1")],
    ["answer", () => answerQuestionRoundAction("task", "t1", "r1", ANSWERS)],
    ["resolve", () => resolveQuestionRoundAction("task", "t1", "r1")],
    ["withdraw", () => withdrawQuestionRoundAction("task", "t1", "r1")],
    ["open targets", () => getOpenQuestionTargetsAction("p", "task")],
  ])("%s refuses without a session", async (_name, act) => {
    mocks.auth = null;
    expect(await act()).toEqual({ success: false, code: "UNAUTHORIZED", error: "Unauthorized" });
  });

  it.each([
    ["answer", () => answerQuestionRoundAction("document", "d1", "r1", ANSWERS)],
    ["resolve", () => resolveQuestionRoundAction("document", "d1", "r1")],
    ["withdraw", () => withdrawQuestionRoundAction("document", "d1", "r1")],
  ])("%s needs editor access to the target", async (_name, act) => {
    mocks.denyEntity.mockResolvedValueOnce({ success: false, error: "denied" });
    expect(await act()).toEqual({ success: false, code: "ACCESS_DENIED", error: "denied" });
    expect(mocks.denyEntity).toHaveBeenCalledWith(mocks.auth, "document", "d1", "editor");
    expect(mocks.answerRound).not.toHaveBeenCalled();
    expect(mocks.resolveRound).not.toHaveBeenCalled();
    expect(mocks.withdrawRound).not.toHaveBeenCalled();
  });

  it("reports a missing target as NOT_FOUND, not ACCESS_DENIED", async () => {
    mocks.denyEntity.mockResolvedValueOnce({ success: false, error: "Task not found" });
    expect(await resolveQuestionRoundAction("task", "t1", "r1")).toEqual({
      success: false, code: "NOT_FOUND", error: "Task not found",
    });
  });

  const OBJ = { not: "x" } as never;
  it.each([
    ["get", () => getQuestionRoundsAction("task", OBJ)],
    ["answer target", () => answerQuestionRoundAction("task", OBJ, "r1", ANSWERS)],
    ["answer round", () => answerQuestionRoundAction("task", "t1", OBJ, ANSWERS)],
    ["answer answers", () => answerQuestionRoundAction("task", "t1", "r1", [{ questionId: OBJ, selectedOptionId: null, customText: null }])],
    ["answer empty", () => answerQuestionRoundAction("task", "t1", "r1", [])],
    ["answer cap", () => answerQuestionRoundAction("task", "t1", "r1", Array.from({ length: 201 }, () => ANSWERS[0]))],
    ["resolve", () => resolveQuestionRoundAction("task", "t1", OBJ)],
    ["withdraw", () => withdrawQuestionRoundAction("task", OBJ, "r1")],
    ["open targets", () => getOpenQuestionTargetsAction(OBJ, "task")],
  ])("%s refuses an object-shaped or oversized argument before any lookup", async (_name, act) => {
    expect(await act()).toEqual({ success: false, code: "INVALID_ARGS", error: "Invalid arguments" });
    expect(mocks.denyEntity).not.toHaveBeenCalled();
    expect(mocks.denyProject).not.toHaveBeenCalled();
    expect(mocks.roundFindFirst).not.toHaveBeenCalled();
  });

  it("answers as the signed-in user and revalidates the target's pages", async () => {
    mocks.answerRound.mockResolvedValue({ round: { uuid: "r1" }, becameAnswered: true });
    expect(await answerQuestionRoundAction("proposal", "pr1", "r1", ANSWERS)).toEqual({ success: true, data: { uuid: "r1" } });
    expect(mocks.answerRound).toHaveBeenCalledWith({
      companyUuid: "c", targetType: "proposal", targetUuid: "pr1", roundUuid: "r1", answers: ANSWERS, actor: { type: "user", uuid: "u" },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/projects/p/proposals/pr1");
  });

  it.each([
    ["resolve", resolveQuestionRoundAction, mocks.resolveRound],
    ["withdraw", withdrawQuestionRoundAction, mocks.withdrawRound],
  ] as const)("%s acts as the signed-in user on a round of that target", async (_name, action, service) => {
    service.mockResolvedValue({ uuid: "r1", status: "resolved" });
    expect(await action("task", "t1", "r1")).toEqual({ success: true, data: { uuid: "r1", status: "resolved" } });
    expect(mocks.roundFindFirst).toHaveBeenCalledWith({
      where: { uuid: "r1", companyUuid: "c", targetType: "task", targetUuid: "t1" }, select: { uuid: true },
    });
    expect(service).toHaveBeenCalledWith({ companyUuid: "c", roundUuid: "r1", actor: { type: "user", uuid: "u" } });
  });

  it.each([
    ["resolve", resolveQuestionRoundAction, mocks.resolveRound],
    ["withdraw", withdrawQuestionRoundAction, mocks.withdrawRound],
  ] as const)("%s refuses a round that belongs to another target", async (_name, action, service) => {
    mocks.roundFindFirst.mockResolvedValue(null);
    expect(await action("task", "t1", "r-elsewhere")).toEqual({ success: false, code: "ROUND_NOT_FOUND", error: "Question round not found" });
    expect(service).not.toHaveBeenCalled();
  });

  it("passes a round-service refusal and its code through, and hides unexpected errors", async () => {
    mocks.resolveRound.mockRejectedValueOnce(new QuestionRoundError("NOT_OWNER", "Only the opener can resolve this question round"));
    expect(await resolveQuestionRoundAction("task", "t1", "r1")).toEqual({
      success: false, code: "NOT_OWNER", error: "Only the opener can resolve this question round",
    });
    mocks.withdrawRound.mockRejectedValueOnce(new Error("db down"));
    expect(await withdrawQuestionRoundAction("task", "t1", "r1")).toEqual({
      success: false, code: "FAILED", error: "Failed to withdraw question round",
    });
  });

  it("lists a project's open targets for a viewer", async () => {
    mocks.listOpen.mockResolvedValue(["t1"]);
    expect(await getOpenQuestionTargetsAction("p", "idea")).toEqual({ success: true, data: ["t1"] });
    expect(mocks.denyProject).toHaveBeenCalledWith(mocks.auth, "p", "viewer");
    expect(mocks.listOpen).toHaveBeenCalledWith("c", "p", "idea");
    expect(await getOpenQuestionTargetsAction("p", "comment" as never)).toEqual({ success: false, code: "INVALID_TARGET", error: "Invalid target type" });
  });
});
