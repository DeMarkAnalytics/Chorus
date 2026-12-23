import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

const mockUpdate = vi.hoisted(() => vi.fn());
const { T, P } = vi.hoisted(() => ({ T: "11111111-1111-4111-8111-111111111111", P: "22222222-2222-4222-8222-222222222222" }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: vi.fn(async () => null),
  denyUnlessProjectAccess: vi.fn(async () => null),
}));
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));
vi.mock("@/services/task.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/task.service")>()),
  getTaskByUuid: vi.fn(async () => ({ uuid: T, projectUuid: P, status: "in_progress" })),
  updateTask: mockUpdate,
  forceUpdateTask: mockUpdate,
}));

import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../actions";
import { updateTaskStatusAction } from "../[taskUuid]/actions";

const ACTOR = { actorType: "user", actorUuid: "u", auth: { type: "user", companyUuid: "c", actorUuid: "u" } };
const blocked = new OpenQuestionRoundError("round-1", "task", "t", 1);

describe("task UI actions refused by an open question round", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["kanban move to To Verify", () => moveTaskToColumnAction(T, "to_verify", P)],
    ["kanban drag to Done", () => moveTaskToColumnAction(T, "done", P)],
    ["task detail status change", () => updateTaskStatusAction(T, "to_verify")],
  ])("%s shows the OPEN_QUESTION_ROUND message", async (_label, act) => {
    mockUpdate.mockRejectedValue(blocked);
    expect(await act()).toEqual({ success: false, error: blocked.message, openRoundNumber: 1 });
    expect(blocked.message).toContain("round-1");
  });

  it.each([
    ["kanban move", () => moveTaskToColumnAction(T, "to_verify", P)],
    ["kanban drag to Done", () => moveTaskToColumnAction(T, "done", P)],
    ["task detail status change", () => updateTaskStatusAction(T, "to_verify")],
  ])("%s passes the status it read", async (_label, act) => {
    mockUpdate.mockResolvedValue({});
    expect((await act()).success).toBe(true);
    expect(mockUpdate).toHaveBeenCalledWith(T, { status: "to_verify" }, ACTOR, "in_progress");
  });

  it("kanban forced move passes the status it read", async () => {
    mockUpdate.mockResolvedValue({ task: {}, skipped: [] });
    expect(await forceMoveTaskToColumnAction(T, "in_progress")).toEqual({ success: true });
    expect(mockUpdate).toHaveBeenCalledWith(T, { status: "in_progress" }, ACTOR, "in_progress");
  });

  it("keeps the generic message for other failures", async () => {
    mockUpdate.mockRejectedValue(new Error("db down"));
    expect(await moveTaskToColumnAction(T, "to_verify", P)).toEqual({ success: false, error: "Failed to move task" });
    expect(await updateTaskStatusAction(T, "to_verify")).toEqual({ success: false, error: "Failed to update task status" });
  });
});
