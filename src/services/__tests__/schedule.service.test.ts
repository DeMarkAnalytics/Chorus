import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-handler";
import { ProjectNotFoundError } from "@/services/project-access.service";

const db = vi.hoisted(() => ({
  agent: { findFirst: vi.fn(), findMany: vi.fn() },
  project: { findMany: vi.fn() },
  task: { findMany: vi.fn() },
  schedule: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), delete: vi.fn() },
  scheduleRun: { findMany: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const access = vi.hoisted(() => ({
  accessibleProjectUuids: vi.fn(),
  accessibleProjectWhere: vi.fn(),
  computeProjectAccess: vi.fn(),
  requireProjectAccess: vi.fn(),
}));
vi.mock("@/services/project-access.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/project-access.service")>(),
  ...access,
}));
const getUserAccountState = vi.hoisted(() => vi.fn());
vi.mock("@/services/local-user.service", () => ({ getUserAccountState }));
vi.mock("@/services/project-access-preview.service", () => ({ lockProjectAccess: vi.fn() }));
vi.mock("@/services/task.service", () => ({
  assertAssigneeProjectAccess: vi.fn(),
  AssigneeAccessError: class extends Error {},
}));

import {
  createSchedule,
  deleteSchedule,
  getSchedule,
  listRuns,
  listScheduleOptions,
  listSchedules,
  pauseSchedule,
  previewNextRuns,
  resumeSchedule,
  updateSchedule,
  type CreateScheduleInput,
} from "@/services/schedule.service";
import { AssigneeAccessError, assertAssigneeProjectAccess } from "@/services/task.service";

const company = "company";
const actor = { type: "user", uuid: "owner" } as const;
const now = new Date("2026-12-05T15:00:00Z");
const input: CreateScheduleInput = {
  name: " QA sweep ",
  projectUuid: "project",
  cron: "0 6,15 * * *",
  timezone: "America/Phoenix",
  assigneeUuid: "assignee",
  template: { title: "QA {{date}}", acceptanceCriteriaItems: [{ description: "Check QA" }] },
};
const schedule = {
  ...input,
  uuid: "schedule",
  companyUuid: company,
  enabled: true,
  lastTaskUuid: null,
  nextRunAt: new Date("2026-12-05T22:00:00Z"),
};

describe("schedule service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    db.$transaction.mockImplementation((run) => run(db));
    db.$queryRaw.mockImplementation((sql: TemplateStringsArray) =>
      sql.join("").includes('FROM "Agent"') ? [{ roles: [], permissions: ["task:write"] }] : [],
    );
    db.schedule.findFirst.mockResolvedValue(schedule);
    db.schedule.findMany.mockResolvedValue([schedule]);
    db.schedule.update.mockResolvedValue(schedule);
    db.schedule.delete.mockResolvedValue(schedule);
    db.scheduleRun.findMany.mockResolvedValue([]);
    access.accessibleProjectUuids.mockResolvedValue(["project", "another"]);
    access.accessibleProjectWhere.mockResolvedValue({ companyUuid: company });
    db.project.findMany.mockResolvedValue([
      { uuid: "project", name: "QA", visibility: "public" },
      { uuid: "another", name: "Restricted", visibility: "private" },
    ]);
    db.agent.findMany.mockResolvedValue([]);
    access.computeProjectAccess.mockResolvedValue({ level: "none" });
  });
  afterEach(() => vi.useRealTimers());

  it("stores the template, creator and next run", async () => {
    db.schedule.create.mockResolvedValue(schedule);
    expect(await createSchedule(company, actor, { ...input, timezone: " America/Phoenix " })).toEqual(schedule);
    expect(db.schedule.create).toHaveBeenCalledWith({
      data: {
        ...input,
        name: "QA sweep",
        companyUuid: company,
        enabled: true,
        template: { title: "QA {{date}}", acceptanceCriteriaItems: [{ description: "Check QA", required: true }] },
        nextRunAt: schedule.nextRunAt,
        createdByType: "user",
        createdByUuid: "owner",
      },
    });
    expect(assertAssigneeProjectAccess).toHaveBeenCalledWith(
      company, { type: "agent", uuid: "assignee" }, "project", db,
    );
  });

  it("creates a disabled schedule without a pending tick", async () => {
    await createSchedule(company, actor, { ...input, enabled: false });
    expect(db.schedule.create).toHaveBeenCalledWith({ data: expect.objectContaining({ enabled: false, nextRunAt: null }) });
  });

  it.each([
    [{ cron: "* * * * * *" }, "five-field cron expression"],
    [{ cron: "@daily" }, "five-field cron expression"],
    [{ cron: "Dec 5, 2026 15:00 UTC" }, "five-field cron expression"],
    [{ cron: "61 * * * *" }, "five-field cron expression"],
    [{ cron: "0 0 31 2 *" }, "has no future run"],
    [{ cron: `0 0 * * ${Array.from({ length: 130 }, () => "1").join(",")}` }, "five-field cron expression"],
    [{ timezone: "America/Atlantis" }, "valid IANA time zone"],
    [{ timezone: "+05:00" }, "valid IANA time zone"],
    [{ name: " " }, "Schedule name is required"],
    [{ template: { ...input.template, title: " " } }, "Scheduled task title is required"],
    [{ template: { ...input.template, acceptanceCriteriaItems: [] } }, "At least one acceptance criterion"],
    [{ template: { ...input.template, storyPoints: -1 } }, "between 0 and 1000"],
    [{ template: { ...input.template, storyPoints: 1001 } }, "between 0 and 1000"],
  ])("rejects invalid schedule input %j", async (overrides, message) => {
    await expect(createSchedule(company, actor, { ...input, ...overrides })).rejects.toThrow(message);
    expect(db.schedule.create).not.toHaveBeenCalled();
  });

  it.each([null, { roles: [], permissions: ["task:read"] }])("rejects invalid assignee %j", async (agent) => {
    db.$queryRaw.mockImplementation((sql: TemplateStringsArray) =>
      sql.join("").includes('FROM "Agent"') && agent ? [agent] : [],
    );
    await expect(createSchedule(company, actor, input)).rejects.toThrow("task:write");
    expect(db.$queryRaw).toHaveBeenCalledWith(expect.arrayContaining([expect.stringContaining('FROM "Agent"')]), "assignee", company);
    expect(db.schedule.create).not.toHaveBeenCalled();
  });

  it("rejects a task writer who lacks access to the private project", async () => {
    vi.mocked(assertAssigneeProjectAccess).mockRejectedValue(new AssigneeAccessError());
    await expect(createSchedule(company, actor, { ...input, projectUuid: "private" }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("editor access") });
    expect(assertAssigneeProjectAccess).toHaveBeenCalledWith(company, { type: "agent", uuid: "assignee" }, "private", db);
    expect(db.schedule.create).not.toHaveBeenCalled();
  });

  it("rechecks project existence and editor access inside the create transaction", async () => {
    access.requireProjectAccess.mockRejectedValueOnce(new ProjectNotFoundError());
    await expect(createSchedule(company, actor, input)).rejects.toMatchObject({ status: 404 });
    access.requireProjectAccess.mockRejectedValueOnce(new ApiError("FORBIDDEN", "Insufficient project access", 403));
    await expect(createSchedule(company, actor, input)).rejects.toMatchObject({ status: 403 });
    expect(access.requireProjectAccess).toHaveBeenLastCalledWith(
      { companyUuid: company, type: "user", actorUuid: "owner" }, "project", "editor", db,
    );
    expect(db.schedule.create).not.toHaveBeenCalled();
  });

  it("preserves unexpected project access errors", async () => {
    const error = new Error("database unavailable");
    vi.mocked(assertAssigneeProjectAccess).mockRejectedValue(error);
    await expect(createSchedule(company, actor, input)).rejects.toBe(error);
  });

  it("fetches, lists by project, lists runs and deletes within the company", async () => {
    await expect(getSchedule(company, actor, "schedule")).resolves.toEqual({ ...schedule, lastTaskProjectUuid: null });
    await listSchedules(company, actor);
    expect(db.schedule.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { companyUuid: company, projectUuid: { in: ["project", "another"] } },
    }));
    await listSchedules(company, actor, { projectUuid: "project" });
    expect(db.schedule.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { companyUuid: company, projectUuid: { in: ["project"] } },
    }));
    await listRuns(company, actor, "schedule");
    expect(db.scheduleRun.findMany).toHaveBeenCalledWith({
      where: { companyUuid: company, scheduleUuid: "schedule" },
      orderBy: [{ startedAt: "desc" }, { scheduledFor: "desc" }],
      take: 500,
    });
    await deleteSchedule(company, actor, "schedule");
    expect(db.schedule.delete).toHaveBeenCalledWith({ where: { uuid: "schedule", companyUuid: company } });
  });

  it("redacts moved tasks from schedule responses without changing stored pointers", async () => {
    const withLastTask = { ...schedule, lastTaskUuid: "moved" };
    db.schedule.findFirst.mockResolvedValue(withLastTask);
    db.schedule.findMany.mockResolvedValue([withLastTask]);
    db.schedule.update.mockResolvedValue(withLastTask);
    db.scheduleRun.findMany.mockResolvedValue([{ taskUuid: "moved" }, { taskUuid: "local" }]);
    db.task.findMany.mockResolvedValue([
      { uuid: "moved", projectUuid: "another" },
      { uuid: "local", projectUuid: schedule.projectUuid },
    ]);

    await expect(getSchedule(company, actor, "schedule")).resolves.toMatchObject({ lastTaskUuid: null, lastTaskProjectUuid: null });
    await expect(listSchedules(company, actor)).resolves.toMatchObject([{ lastTaskUuid: null, lastTaskProjectUuid: null }]);
    await expect(pauseSchedule(company, actor, "schedule")).resolves.toMatchObject({ lastTaskUuid: null, lastTaskProjectUuid: null });
    await expect(listRuns(company, actor, "schedule")).resolves.toEqual([
      { taskUuid: null, taskProjectUuid: null },
      { taskUuid: "local", taskProjectUuid: "project" },
    ]);
    expect(withLastTask.lastTaskUuid).toBe("moved");
    access.computeProjectAccess.mockResolvedValue({ level: "viewer" });
    await expect(getSchedule(company, actor, "schedule")).resolves.toMatchObject({ lastTaskUuid: "moved", lastTaskProjectUuid: "another" });
    await expect(listRuns(company, actor, "schedule")).resolves.toEqual([
      { taskUuid: "moved", taskProjectUuid: "another" },
      { taskUuid: "local", taskProjectUuid: "project" },
    ]);
  });

  it("returns labels and only accessible projects, including read-only projects", async () => {
    db.agent.findMany.mockResolvedValue([{ uuid: "agent", name: "Agent" }]);
    db.project.findMany.mockResolvedValue([
      { uuid: "project", name: "QA", visibility: "public" },
      { uuid: "another", name: "Restricted", visibility: "private" },
      { uuid: "inaccessible", name: "Unlisted", visibility: "private" },
    ]);
    access.computeProjectAccess.mockImplementation((_auth, uuid) => ({
      level: uuid === "another" ? "viewer" : "none",
    }));
    await expect(listScheduleOptions(company, actor)).resolves.toEqual({
      projects: [
        { uuid: "project", name: "QA", canEdit: true },
        { uuid: "another", name: "Restricted", canEdit: false },
      ],
      assignees: [{ uuid: "agent", name: "Agent" }],
    });
    expect(db.agent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { companyUuid: company } }));
  });

  it("bounds simultaneous private project access reads for schedule options", async () => {
    const projects = Array.from({ length: 20 }, (_, index) => ({
      uuid: String(index), name: String(index), visibility: "private",
    }));
    db.project.findMany.mockResolvedValue(projects);
    let pending = 0;
    let peak = 0;
    access.computeProjectAccess.mockImplementation(async () => {
      pending++;
      peak = Math.max(peak, pending);
      await Promise.resolve();
      pending--;
      return { level: "editor" };
    });

    const result = await listScheduleOptions(company, actor);
    expect(result.projects.map(({ uuid }) => uuid)).toEqual(projects.map(({ uuid }) => uuid));
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(8);
  });

  it("offers only task-writing agents with eligible owners and editor access", async () => {
    access.requireProjectAccess.mockResolvedValue({ uuid: "another", name: "Restricted", visibility: "private", accessLevel: "admin" });
    const eligible = { uuid: "agent", name: "Agent", ownerUuid: "editor", roles: ["developer_agent"], permissions: [] };
    db.agent.findMany.mockResolvedValue([
      eligible,
      { ...eligible, uuid: "outside", ownerUuid: "outside" },
      { ...eligible, uuid: "read-only", ownerUuid: "reader" },
      { ...eligible, uuid: "ownerless", ownerUuid: null },
      { ...eligible, uuid: "removed", ownerUuid: "removed" },
      { ...eligible, uuid: "ineligible", ownerUuid: "ineligible" },
      { ...eligible, uuid: "inactive", ownerUuid: "inactive" },
      { ...eligible, uuid: "no-task-write", roles: [] },
    ]);
    getUserAccountState.mockImplementation((_company, uuid) => {
      if (uuid === "removed") return null;
      return {
        authType: uuid === "ineligible" ? "local" : "oidc",
        deletedAt: null, status: uuid === "inactive" ? "disabled" : "active",
        company: { localAuthEnabled: false, oidcEnabled: true },
      };
    });
    access.computeProjectAccess.mockImplementation(({ actorUuid }) => ({
      level: ({ editor: "editor", reader: "viewer" } as Record<string, string>)[actorUuid] ?? "none",
    }));

    await expect(listScheduleOptions(company, actor, "another")).resolves.toEqual({
      projects: [{ uuid: "another", name: "Restricted", canEdit: true }],
      assignees: [{ uuid: "agent", name: "Agent" }],
    });
    expect(db.project.findMany).not.toHaveBeenCalled();
    expect(access.requireProjectAccess).toHaveBeenCalledWith(expect.objectContaining({ actorUuid: "owner" }), "another", "editor");
  });

  it("allows ownerless task-writing agents in public projects", async () => {
    access.requireProjectAccess.mockResolvedValue({ uuid: "project", visibility: "public", accessLevel: "editor" });
    db.agent.findMany.mockResolvedValue([{ uuid: "agent", name: "Agent", ownerUuid: null, roles: [], permissions: ["task:write"] }]);
    await expect(listScheduleOptions(company, actor, "project")).resolves.toMatchObject({
      assignees: [{ uuid: "agent", name: "Agent" }],
    });
  });

  it("denies assignee discovery for a project the caller cannot edit", async () => {
    access.requireProjectAccess.mockRejectedValue(new ApiError("FORBIDDEN", "Insufficient project access", 403));
    await expect(listScheduleOptions(company, actor, "another")).rejects.toMatchObject({ status: 403 });
    expect(db.agent.findMany).not.toHaveBeenCalled();
  });

  it("checks agent-owner project visibility and denies missing or inaccessible rows", async () => {
    db.agent.findFirst.mockResolvedValue({ ownerUuid: "owner" });
    const agent = { type: "agent", uuid: "agent" } as const;
    await listSchedules(company, agent);
    expect(access.accessibleProjectUuids).toHaveBeenCalledWith({
      companyUuid: company, type: "agent", actorUuid: "agent", ownerUuid: "owner",
    });
    access.requireProjectAccess.mockRejectedValue(new ProjectNotFoundError());
    await expect(getSchedule(company, agent, "schedule")).rejects.toMatchObject({
      code: "NOT_FOUND", status: 404, message: "Schedule not found",
    });
    access.requireProjectAccess.mockRejectedValue(new ApiError("FORBIDDEN", "Insufficient project access", 403));
    await expect(deleteSchedule(company, agent, "schedule")).rejects.toMatchObject({ status: 403 });
    expect(access.requireProjectAccess).toHaveBeenLastCalledWith(expect.anything(), "project", "editor", db);
    expect(db.schedule.delete).not.toHaveBeenCalled();
    db.schedule.findFirst.mockResolvedValue(null);
    await expect(getSchedule("other-company", actor, "schedule")).rejects.toThrow("Schedule not found");
    db.agent.findFirst.mockResolvedValue(null);
    await expect(listSchedules(company, agent)).rejects.toThrow("must be an agent in this company");
    await expect(getSchedule(company, agent, "schedule")).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    [{ cron: "30 * * * *" }, "2026-12-05T15:30:00Z"],
    [{ timezone: "UTC" }, "2026-12-06T06:00:00Z"],
  ])("recomputes nextRunAt from now after changing %j", async (patch, next) => {
    await updateSchedule(company, actor, "schedule", patch);
    expect(db.schedule.update).toHaveBeenCalledWith({
      where: { companyUuid: company, uuid: "schedule" },
      data: expect.objectContaining({ ...patch, nextRunAt: new Date(next) }),
    });
  });

  it("accepts the 1000-hour limit on edit and rejects values above it", async () => {
    await updateSchedule(company, actor, "schedule", { template: { ...input.template, storyPoints: 1000 } });
    expect(db.schedule.update.mock.calls[0][0].data.template).toMatchObject({ storyPoints: 1000 });
    await expect(updateSchedule(company, actor, "schedule", {
      template: { ...input.template, storyPoints: 1001 },
    })).rejects.toThrow("between 0 and 1000");
    expect(db.schedule.update).toHaveBeenCalledOnce();
  });

  it("keeps the next tick on template and name edits", async () => {
    await updateSchedule(company, actor, "schedule", { name: " Retitled ", template: input.template });
    const { data } = db.schedule.update.mock.calls[0][0];
    expect(data).toMatchObject({ name: "Retitled", template: { title: "QA {{date}}" } });
    expect(data).not.toHaveProperty("nextRunAt");
  });

  it("clears the next tick at disable and computes a new one when resumed", async () => {
    await updateSchedule(company, actor, "schedule", { enabled: false });
    expect(db.schedule.update.mock.calls[0][0].data).toMatchObject({ enabled: false, nextRunAt: null });
    await pauseSchedule(company, actor, "schedule");
    expect(db.schedule.update.mock.calls[1][0].data).toEqual({ enabled: false, nextRunAt: null });
    db.schedule.findFirst.mockResolvedValue({ ...schedule, enabled: false, nextRunAt: null });
    vi.setSystemTime(new Date("2026-12-08T14:00:00Z"));
    await resumeSchedule(company, actor, "schedule");
    expect(db.schedule.update.mock.calls[2][0].data).toMatchObject({
      enabled: true, nextRunAt: new Date("2026-12-08T22:00:00Z"),
    });
  });

  it.each([
    ["America/Phoenix", "2026-12-05T13:00:00Z", [
      "2026-12-05T22:00:00Z", "2026-12-06T13:00:00Z", "2026-12-06T22:00:00Z", "2026-12-07T13:00:00Z", "2026-12-07T22:00:00Z",
    ]],
    ["America/New_York", "2026-03-07T11:00:00Z", [
      "2026-03-07T20:00:00Z", "2026-03-08T10:00:00Z", "2026-03-08T19:00:00Z", "2026-03-09T10:00:00Z", "2026-03-09T19:00:00Z",
    ]],
  ])("previews the next five ticks in %s", (timezone, from, expected) => {
    expect(previewNextRuns(company, actor, input.cron, timezone, new Date(from))).toEqual(expected.map((date) => new Date(date)));
  });

  it("defaults preview to the current time and trims time zones as save does", () => {
    const expected = previewNextRuns(company, actor, input.cron, input.timezone);
    expect(expected[0]).toEqual(schedule.nextRunAt);
    expect(previewNextRuns(company, actor, input.cron, " America/Phoenix ")).toEqual(expected);
  });

  it("trims the cron before the length check, as save does", () => {
    const padded = `${input.cron}${" ".repeat(257 - input.cron.length)}`;
    expect(previewNextRuns(company, actor, padded, input.timezone)).toEqual(previewNextRuns(company, actor, input.cron, input.timezone));
  });
});
