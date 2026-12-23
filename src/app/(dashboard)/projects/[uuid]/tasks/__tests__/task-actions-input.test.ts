// Every task board action rejects malformed input before it reads anything.
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  checkAcceptanceCriteriaGate: mocks.service,
}));

import {
  fetchBoardTasksAction, fetchTasksAction, forceMoveTaskToColumnAction, getProjectDependenciesAction, moveTaskToColumnAction,
} from "../actions";

const T = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const invalid = { success: false, error: "Invalid input" };
const malformed = [["a number", 42], ["null", null], ["undefined", undefined], ["an object", {}], ["an array", [T]], ["an empty string", ""], ["not a UUID", "task-1"]] as const;

describe.each(malformed)("an ID that is %s", (_label, value) => {
  const id = value as unknown as string;

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["move, task", () => moveTaskToColumnAction(id, "in_progress", P), invalid],
    ["move, project", () => moveTaskToColumnAction(T, "in_progress", id), invalid],
    ["forced move", () => forceMoveTaskToColumnAction(id, "in_progress"), invalid],
    ["task list", () => fetchTasksAction(id), invalid],
    ["dependencies", () => getProjectDependenciesAction(id), { nodes: [], edges: [] }],
  ])("is rejected before any lookup: %s", async (_name, act, expected) => {
    expect(await act()).toEqual(expected);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });
});

describe("other malformed arguments", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["move, column", () => moveTaskToColumnAction(T, 1 as unknown as string, P), invalid],
    ["move, expected status", () => moveTaskToColumnAction(T, "todo", P, {} as unknown as string), invalid],
    ["forced move, status", () => forceMoveTaskToColumnAction(T, {} as unknown as string), invalid],
    ["board tasks, project", () => fetchBoardTasksAction({} as unknown as string, null), { success: false, error: "Invalid task scope" }],
  ])("are rejected before any lookup: %s", async (_name, act, expected) => {
    expect(await act()).toEqual(expected);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });
});
