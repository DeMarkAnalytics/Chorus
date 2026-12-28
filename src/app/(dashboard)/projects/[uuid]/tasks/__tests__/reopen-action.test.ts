// Reopen and dragging a card to To Do share this action, so they write the same task change and activity.
import { ApiError } from "@/lib/api-handler";
import { TaskStatusChangedError } from "@/services/edit-conflict-error";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ update: vi.fn(), force: vi.fn(), createActivity: vi.fn(), status: "done",
  taskUuid: "11111111-1111-4111-8111-111111111111", projectUuid: "22222222-2222-4222-8222-222222222222" }));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: vi.fn(async () => null),
  denyUnlessProjectAccess: vi.fn(async () => null),
}));
vi.mock("@/services/activity.service", () => ({ createActivity: mocks.createActivity }));
vi.mock("@/services/task.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/task.service")>()),
  getTaskByUuid: vi.fn(async () => ({ uuid: mocks.taskUuid, projectUuid: mocks.projectUuid, status: mocks.status })),
  updateTask: mocks.update,
  forceUpdateTask: mocks.force,
}));

import { DESIGN_TASK_STAYS_FINISHED_MESSAGE, DESIGN_TASK_UNAPPROVED_MESSAGE } from "@/services/task.service";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "../actions";
import { updateTaskStatusAction, verifyTaskAction } from "../[taskUuid]/actions";

const actor = { actorType: "user", actorUuid: "u", auth: { type: "user", companyUuid: "c", actorUuid: "u" } };

describe("moving a finished task to To Do", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = "done";
    mocks.update.mockResolvedValue({});
  });

  it("opens a task shown as Done and leaves the activity to updateTask", async () => {
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, "done")).toEqual({ success: true });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(mocks.taskUuid, { status: "open" }, actor, "done", { moveToTodo: true });
    expect(mocks.createActivity).not.toHaveBeenCalled();
  });

  it("names the reason when the task changed during the move", async () => {
    mocks.update.mockRejectedValue(new TaskStatusChangedError());
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, "done")).toEqual({ success: false, error: new TaskStatusChangedError().message, reason: "statusChanged" });
  });

  // Dragging a closed card to Done sends it to To Verify first, which is a reopen.
  it.each([["done", "todo"], ["closed", "done"]])("names the reason when a %s design task moved to %s has a closed or deleted proposal", async (status, column) => {
    mocks.status = status;
    mocks.update.mockRejectedValue(new ApiError("INVALID_STATUS_TRANSITION", DESIGN_TASK_STAYS_FINISHED_MESSAGE, 400));
    expect(await moveTaskToColumnAction(mocks.taskUuid, column, mocks.projectUuid)).toEqual({
      success: false, error: DESIGN_TASK_STAYS_FINISHED_MESSAGE, reason: "designTaskStaysFinished",
    });
  });

  it("does not call an unapproved design task finished", async () => {
    mocks.status = "to_verify";
    mocks.update.mockRejectedValue(new ApiError("INVALID_STATUS_TRANSITION", DESIGN_TASK_UNAPPROVED_MESSAGE, 400));
    expect(await moveTaskToColumnAction(mocks.taskUuid, "done", mocks.projectUuid)).toEqual({ success: false, error: DESIGN_TASK_UNAPPROVED_MESSAGE });
  });

  it.each(["closed", "in_progress"])("refuses a Reopen shown as done when the task is now %s", async (status) => {
    mocks.status = status;
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, "done")).toMatchObject({ success: false, reason: "statusChanged" });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});


describe("status changes from a stale board or panel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.status = "done";
  });

  it.each(["todo", "in_progress", "to_verify", "done"])("refuses to move a finished task shown as in progress to %s", async (column) => {
    const result = await moveTaskToColumnAction(mocks.taskUuid, column, mocks.projectUuid, "in_progress");
    expect(result).toMatchObject({ success: false, reason: "statusChanged" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([
    ["Start Work", () => updateTaskStatusAction(mocks.taskUuid, "in_progress", "assigned")],
    ["Submit", () => updateTaskStatusAction(mocks.taskUuid, "to_verify", "in_progress")],
    ["Verify", () => verifyTaskAction(mocks.taskUuid, "to_verify")],
    ["Start Anyway", () => forceMoveTaskToColumnAction(mocks.taskUuid, "in_progress", "assigned")],
  ] as const)("refuses %s on a task that has since finished", async (_label, run) => {
    expect(await run()).toMatchObject({ success: false, reason: "statusChanged" });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.force).not.toHaveBeenCalled();
    expect(mocks.createActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["panel", () => updateTaskStatusAction(mocks.taskUuid, "in_progress", "assigned"), mocks.update],
    ["force", () => forceMoveTaskToColumnAction(mocks.taskUuid, "in_progress", "assigned"), mocks.force],
  ] as const)("reports a status change between read and write (%s)", async (_label, run, write) => {
    mocks.status = "assigned";
    write.mockRejectedValueOnce(new TaskStatusChangedError());

    expect(await run()).toMatchObject({ success: false, reason: "statusChanged" });
    expect(write).toHaveBeenCalledExactlyOnceWith(mocks.taskUuid, { status: "in_progress" }, actor, "assigned");
    expect(mocks.createActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["board", () => moveTaskToColumnAction(mocks.taskUuid, "in_progress", mocks.projectUuid, "assigned"), mocks.update, { error: "common.genericError", refreshBoard: true }],
    ["panel", () => updateTaskStatusAction(mocks.taskUuid, "in_progress", "assigned"), mocks.update, {}],
    ["force", () => forceMoveTaskToColumnAction(mocks.taskUuid, "in_progress", "assigned"), mocks.force, {}],
  ] as const)("keeps a conflict unrelated to status distinct (%s)", async (_label, run, write, extra) => {
    mocks.status = "assigned";
    write.mockRejectedValueOnce(new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409));
    expect(await run()).toEqual({ success: false, error: "Task changed during update. Refresh and try again.", ...extra });
  });
});
