import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), access: vi.fn(), getTask: vi.fn(), updateTask: vi.fn(), dependencies: vi.fn(), record: vi.fn(),
  activity: vi.fn(), gate: vi.fn(),
}));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(),
  getAuthContext: mocks.auth,
}));
vi.mock("@/services/task.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/task.service")>(),
  getTaskByUuid: mocks.getTask,
  updateTask: mocks.updateTask,
  checkDependenciesResolved: mocks.dependencies, getBlockersForRecord: mocks.record,
  checkAcceptanceCriteriaGate: mocks.gate,
}));
vi.mock("@/services/project-access.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/project-access.service")>(),
  requireEntityAccess: mocks.access,
}));
vi.mock("@/services/activity.service", () => ({ createActivity: mocks.activity }));

import { PATCH } from "@/app/api/tasks/[uuid]/route";

const auth = { type: "user", companyUuid: "company", actorUuid: "actor", permissions: ["task:write"], roles: [] };
function patch(body: Record<string, unknown>) {
  return PATCH(new NextRequest("http://localhost/api/tasks/task", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ uuid: "task" }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue(auth);
  mocks.getTask.mockResolvedValue({
    uuid: "task", projectUuid: "project", status: "assigned", assigneeType: "agent", assigneeUuid: "actor",
  });
  mocks.dependencies.mockResolvedValue({ resolved: true });
  mocks.gate.mockResolvedValue({ allowed: true });
  mocks.record.mockResolvedValue([]);
  mocks.updateTask.mockResolvedValue({ uuid: "task" });
});

describe("REST task actor propagation", () => {
  it.each(["user", "agent"])("attributes an allowed %s transition", async (type) => {
    mocks.auth.mockResolvedValue({ ...auth, type });
    expect((await patch({ status: "in_progress" })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { status: "in_progress" }, {
      actorType: type, actorUuid: "actor", auth: { ...auth, type },
    }, "assigned");
  });

  it.each(["user", "agent", "super_admin"])("attributes field-only edits by %s", async (type) => {
    mocks.auth.mockResolvedValue({ ...auth, type });
    expect((await patch({ description: "  New description  " })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { description: "New description" }, {
      actorType: type, actorUuid: "actor", auth: { ...auth, type },
    }, "assigned");
  });

  it("preserves authentication and agent permission checks", async () => {
    mocks.auth.mockResolvedValue(null);
    expect((await patch({ description: "new" })).status).toBe(401);
    mocks.auth.mockResolvedValue({ ...auth, type: "agent", permissions: [] });
    expect((await patch({ description: "new" })).status).toBe(403);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it("preserves project access denial", async () => {
    mocks.access.mockRejectedValue(new ApiError("FORBIDDEN", "Insufficient project access", 403));
    expect((await patch({ status: "in_progress" })).status).toBe(403);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it.each(["agent", "super_admin"])("does not bypass existing %s assignee checks", async (type) => {
    mocks.auth.mockResolvedValue({ ...auth, type, actorUuid: "not-assigned" });
    expect((await patch({ status: "in_progress" })).status).toBe(403);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it("preserves validation and unresolved dependency checks", async () => {
    expect((await patch({ status: "done" })).status).toBe(400);
    expect((await patch({ title: " " })).status).toBe(422);
    mocks.dependencies.mockResolvedValue({ resolved: false, blockers: ["upstream"] });
    expect((await patch({ status: "in_progress" })).status).toBe(409);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it("retains actor attribution on an allowed forced transition", async () => {
    mocks.record.mockResolvedValue(["upstream"]);
    expect((await patch({ status: "in_progress", force: true })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { status: "in_progress" }, {
      actorType: "user", actorUuid: "actor", auth,
    }, "assigned");
    expect(mocks.activity).toHaveBeenCalledWith(expect.objectContaining({
      action: "force_status_change", actorType: "user", actorUuid: "actor",
    }));
  });

  it("records no forced change when the update is refused", async () => {
    mocks.record.mockResolvedValue(["upstream"]);
    mocks.updateTask.mockRejectedValue(new ApiError("CONFLICT", "Task changed during update", 409));
    expect((await patch({ status: "in_progress", force: true })).status).toBe(409);
    expect(mocks.activity).not.toHaveBeenCalled();
  });
});

describe("REST task PATCH ideaUuid", () => {
  it.each([
    ["sets", "idea-1", "idea-1"],
    ["clears", null, null],
  ])("%s the direct Idea link", async (_label, input, expected) => {
    expect((await patch({ ideaUuid: input })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { ideaUuid: expected }, {
      actorType: "user", actorUuid: "actor", auth,
    }, "assigned");
  });

  it("leaves the link untouched when ideaUuid is omitted", async () => {
    await patch({ description: "x" });
    expect(mocks.updateTask.mock.calls[0][1]).not.toHaveProperty("ideaUuid");
  });

  it("rejects a non-string ideaUuid with 400", async () => {
    expect((await patch({ ideaUuid: 42 })).status).toBe(400);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it("maps service link-validation errors to 400", async () => {
    mocks.updateTask.mockRejectedValue(
      new ApiError("BAD_REQUEST", "A task linked to a proposal cannot also link to an idea directly", 400),
    );
    const response = await patch({ ideaUuid: "idea-1" });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("cannot also link to an idea");
  });
});

describe("REST task PATCH isDeploy", () => {
  it("preserves an explicit false when clearing the deploy flag", async () => {
    expect((await patch({ isDeploy: false })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { isDeploy: false }, {
      actorType: "user", actorUuid: "actor", auth,
    }, "assigned");
  });

  it("rejects a non-boolean deploy flag", async () => {
    expect((await patch({ isDeploy: "false" })).status).toBe(422);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });
});

describe("REST task PATCH finishing a task", () => {
  const agent = (...permissions: string[]) => ({ ...auth, type: "agent", permissions });
  const permitted: [string, object][] = [["agent", agent("task:write", "task:admin")], ["user", auth]];
  const unmet = {
    allowed: false,
    reason: "Not all required acceptance criteria are passed",
    unresolvedCriteria: [{ uuid: "criterion" }],
  };
  function taskIn(status: string) {
    mocks.getTask.mockResolvedValue({
      uuid: "task", projectUuid: "project", status, assigneeType: "agent", assigneeUuid: "actor",
    });
  }

  it.each([
    ["to_verify", "done"],
    ["assigned", "closed"],
    ["in_progress", "closed"],
    ["to_verify", "closed"],
    ["done", "closed"],
  ])("refuses an assigned agent without task:admin from %s to %s", async (from, to) => {
    taskIn(from);
    mocks.auth.mockResolvedValue(agent("task:write"));
    const response = await patch({ status: to });
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toBe("Missing permission: task:admin");
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it.each(permitted)("refuses done by a permitted %s while a required criterion has not passed", async (_type, context) => {
    taskIn("to_verify");
    mocks.auth.mockResolvedValue(context);
    mocks.gate.mockResolvedValue(unmet);
    const response = await patch({ status: "done", title: "New title" });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toEqual({
      code: "BAD_REQUEST", message: unmet.reason, details: { unresolvedCriteria: unmet.unresolvedCriteria },
    });
    expect(mocks.gate).toHaveBeenCalledWith("company", "task");
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it.each(permitted)("lets a permitted %s set done once the criteria pass", async (type, context) => {
    taskIn("to_verify");
    mocks.auth.mockResolvedValue(context);
    expect((await patch({ status: "done" })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { status: "done" }, {
      actorType: type, actorUuid: "actor",
    }, "to_verify");
  });

  it.each(permitted)("lets a permitted %s close a task without the criteria check", async (_type, context) => {
    taskIn("in_progress");
    mocks.auth.mockResolvedValue(context);
    mocks.gate.mockResolvedValue(unmet);
    expect((await patch({ status: "closed" })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalled();
  });

  it("keeps the assignee check for an agent with task:admin", async () => {
    taskIn("to_verify");
    mocks.auth.mockResolvedValue({ ...agent("task:write", "task:admin"), actorUuid: "not-assigned" });
    expect((await patch({ status: "done" })).status).toBe(403);
    expect(mocks.updateTask).not.toHaveBeenCalled();
  });

  it.each([
    ["starts", "assigned", "in_progress"],
    ["submits", "in_progress", "to_verify"],
    ["sends back", "to_verify", "in_progress"],
    ["reopens to the pool", "assigned", "open"],
  ])("%s its own task with only task:write", async (_label, from, to) => {
    taskIn(from);
    mocks.auth.mockResolvedValue(agent("task:write"));
    mocks.gate.mockResolvedValue(unmet);
    expect((await patch({ status: to })).status).toBe(200);
    expect(mocks.updateTask).toHaveBeenCalledWith("task", { status: to }, {
      actorType: "agent", actorUuid: "actor",
    }, from);
  });
});
