import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

const mockUpdate = vi.hoisted(() => vi.fn());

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
  getTaskByUuid: vi.fn(async () => ({ uuid: "t", projectUuid: "p", status: "in_progress" })),
  updateTask: mockUpdate,
}));

import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../actions";
import { updateTaskStatusAction } from "../[taskUuid]/actions";

const blocked = new OpenQuestionRoundError("round-1", "task", "t", 1);

describe("task UI actions refused by an open question round", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["kanban move to To Verify", () => moveTaskToColumnAction("t", "to_verify", "p")],
    ["kanban drag to Done", () => moveTaskToColumnAction("t", "done", "p")],
    ["task detail status change", () => updateTaskStatusAction("t", "to_verify")],
  ])("%s shows the OPEN_QUESTION_ROUND message", async (_label, act) => {
    mockUpdate.mockRejectedValue(blocked);
    expect(await act()).toEqual({ success: false, error: blocked.message, openRoundNumber: 1 });
    expect(blocked.message).toContain("round-1");
  });

  it.each([
    ["kanban move", () => moveTaskToColumnAction("t", "to_verify", "p")],
    ["kanban drag to Done", () => moveTaskToColumnAction("t", "done", "p")],
    ["kanban forced move", () => forceMoveTaskToColumnAction("t", "to_verify")],
    ["task detail status change", () => updateTaskStatusAction("t", "to_verify")],
  ])("%s passes the status it read", async (_label, act) => {
    mockUpdate.mockResolvedValue({});
    expect((await act()).success).toBe(true);
    expect(mockUpdate).toHaveBeenCalledWith("t", { status: "to_verify" }, { actorType: "user", actorUuid: "u" }, "in_progress");
  });

  it("keeps the generic message for other failures", async () => {
    mockUpdate.mockRejectedValue(new Error("db down"));
    expect(await moveTaskToColumnAction("t", "to_verify", "p")).toEqual({ success: false, error: "Failed to move task" });
    expect(await updateTaskStatusAction("t", "to_verify")).toEqual({ success: false, error: "Failed to update task status" });
  });
});
