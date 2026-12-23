// Task board actions reject malformed task and project IDs, columns and statuses before they read anything.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INVALID_ARGS } from "@/lib/action-args";

const mocks = vi.hoisted(() => ({ access: vi.fn(async () => null), service: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: mocks.access,
  denyUnlessProjectAccess: mocks.access,
}));
vi.mock("@/services/activity.service", () => ({ createActivity: mocks.service }));
vi.mock("@/services/task.service", () => ({
  getTaskByUuid: mocks.service,
  updateTask: mocks.service,
  listTasks: mocks.service,
  listBoardTasks: mocks.service,
  getProjectTaskDependencies: mocks.service,
  checkDependenciesResolved: mocks.service,
}));

import {
  fetchBoardTasksAction, fetchTasksAction, forceMoveTaskToColumnAction, getProjectDependenciesAction, moveTaskToColumnAction,
} from "../actions";

const T = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const malformed = [["a number", 42], ["null", null], ["undefined", undefined], ["an object", {}], ["an array", [T]], ["an empty string", ""], ["not a UUID", "task-1"]] as const;

describe.each(malformed)("an ID that is %s", (_label, value) => {
  const id = value as unknown as string;

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["move, task", () => moveTaskToColumnAction(id, "in_progress", P), INVALID_ARGS],
    ["move, project", () => moveTaskToColumnAction(T, "in_progress", id), INVALID_ARGS],
    ["forced move", () => forceMoveTaskToColumnAction(id, "in_progress"), INVALID_ARGS],
    ["task list", () => fetchTasksAction(id), INVALID_ARGS],
    ["dependencies", () => getProjectDependenciesAction(id), { nodes: [], edges: [] }],
    ["board tasks", () => fetchBoardTasksAction(id, null), { success: false, error: "Invalid task scope" }],
  ])("is rejected before any lookup: %s", async (_name, act, expected) => {
    expect(await act()).toEqual(expected);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });
});

describe("other malformed arguments", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["move, column", () => moveTaskToColumnAction(T, 1 as unknown as string, P)],
    ["move, expected status", () => moveTaskToColumnAction(T, "todo", P, {} as unknown as string)],
    ["forced move, status", () => forceMoveTaskToColumnAction(T, {} as unknown as string)],
    ["forced move, unknown status", () => forceMoveTaskToColumnAction(T, "unknown")],
    ["forced move, status other than in_progress", () => forceMoveTaskToColumnAction(T, "done")],
  ])("are rejected before any lookup: %s", async (_name, act) => {
    expect(await act()).toEqual(INVALID_ARGS);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });
});
