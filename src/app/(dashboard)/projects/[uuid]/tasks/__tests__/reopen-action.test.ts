// Reopen and dragging a card to To Do share this action, so they write the same task change and activity.
import { ApiError } from "@/lib/api-handler";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ update: vi.fn(), createActivity: vi.fn(), status: "done",
  taskUuid: "11111111-1111-4111-8111-111111111111", projectUuid: "22222222-2222-4222-8222-222222222222" }));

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
}));

import { moveTaskToColumnAction } from "../actions";

const actor = { actorType: "user", actorUuid: "u", auth: { type: "user", companyUuid: "c", actorUuid: "u" } };

describe("moving a finished task to To Do", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = "done";
    mocks.update.mockResolvedValue({});
  });

  it.each([["drag", undefined], ["Reopen", "done"]])("%s opens the task and leaves the activity to updateTask", async (_label, expected) => {
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, expected)).toEqual({ success: true });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(mocks.taskUuid, { status: "open" }, actor, "done");
    expect(mocks.createActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["CONFLICT", "statusChanged"],
    ["INVALID_STATUS_TRANSITION", "designTaskStaysFinished"],
  ])("names the reason when updateTask refuses with %s", async (code, reason) => {
    mocks.update.mockRejectedValue(new ApiError(code, "refused", 409));
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, "done")).toEqual({ success: false, error: "Failed to move task", reason });
  });

  it.each(["closed", "in_progress"])("refuses a Reopen shown as done when the task is now %s", async (status) => {
    mocks.status = status;
    expect(await moveTaskToColumnAction(mocks.taskUuid, "todo", mocks.projectUuid, "done")).toMatchObject({ success: false, reason: "statusChanged" });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
