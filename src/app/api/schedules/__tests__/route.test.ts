import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";
import { GET as list, POST as create } from "../route";
import { DELETE as remove, GET as get, PATCH as update } from "../[uuid]/route";
import { POST as pause } from "../[uuid]/pause/route";
import { POST as resume } from "../[uuid]/resume/route";
import { POST as run } from "../[uuid]/run/route";
import { GET as history } from "../[uuid]/runs/route";
import { POST as preview } from "../preview/route";
import { GET as options } from "../options/route";
import { withScheduleAccess } from "../handler";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  listSchedules: vi.fn(),
  createSchedule: vi.fn(),
  getSchedule: vi.fn(),
  updateSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  pauseSchedule: vi.fn(),
  resumeSchedule: vi.fn(),
  runNow: vi.fn(),
  listRuns: vi.fn(),
  previewNextRuns: vi.fn(),
  listScheduleOptions: vi.fn(),
}));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: mocks.getAuthContext,
}));
vi.mock("@/services/schedule.service", () => ({
  listSchedules: mocks.listSchedules,
  createSchedule: mocks.createSchedule,
  getSchedule: mocks.getSchedule,
  updateSchedule: mocks.updateSchedule,
  deleteSchedule: mocks.deleteSchedule,
  pauseSchedule: mocks.pauseSchedule,
  resumeSchedule: mocks.resumeSchedule,
  listRuns: mocks.listRuns,
  previewNextRuns: mocks.previewNextRuns,
  listScheduleOptions: mocks.listScheduleOptions,
}));
vi.mock("@/services/schedule-runner.service", () => ({ runNow: mocks.runNow }));

const user = { type: "user", companyUuid: "company", actorUuid: "admin" };
const actor = { type: "user", uuid: "admin" };
const uuid = "schedule";
const params = { params: Promise.resolve({ uuid }) };
const date = new Date("2026-12-06T13:00:00Z");
const scheduleInput = {
  projectUuid: "project",
  name: "QA sweep",
  cron: "0 6 * * *",
  timezone: "America/Phoenix",
  assigneeUuid: "agent",
  template: { title: "Sweep", acceptanceCriteriaItems: [{ description: "Check QA" }] },
};
const schedule = {
  ...scheduleInput,
  uuid,
  companyUuid: user.companyUuid,
  enabled: true,
  nextRunAt: date,
  lastRunAt: null,
  lastRunOutcome: null,
  lastTaskUuid: null,
  createdByType: "user",
  createdByUuid: "admin",
  createdAt: date,
  updatedAt: date,
};
const runRow = {
  uuid: "run", scheduleUuid: uuid, companyUuid: user.companyUuid,
  scheduledFor: date, startedAt: date, trigger: "manual", outcome: "created",
  taskUuid: "task", taskProjectUuid: "project", missedCount: null, error: null,
};
const listOptions = { projects: [{ uuid: "project", name: "QA", canEdit: true }], assignees: [{ uuid: "agent", name: "Agent" }] };
const nextRuns = [date, new Date("2026-12-07T13:00:00Z"), new Date("2026-12-08T13:00:00Z")];

function request(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost/api/schedules${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const accessCases = [
  ["GET /", list, "GET", ""],
  ["POST /", create, "POST", ""],
  ["GET /[uuid]", get, "GET", "/schedule"],
  ["PATCH /[uuid]", update, "PATCH", "/schedule"],
  ["DELETE /[uuid]", remove, "DELETE", "/schedule"],
  ["POST /[uuid]/pause", pause, "POST", "/schedule/pause"],
  ["POST /[uuid]/resume", resume, "POST", "/schedule/resume"],
  ["POST /[uuid]/run", run, "POST", "/schedule/run"],
  ["GET /[uuid]/runs", history, "GET", "/schedule/runs"],
  ["POST /preview", preview, "POST", "/preview"],
  ["GET /options", options, "GET", "/options"],
] as const;

/** What a user who may not change schedules can still call. */
const VIEW_CASES: string[] = ["GET /", "GET /[uuid]", "GET /[uuid]/runs", "GET /options"];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "admin");
  mocks.getAuthContext.mockResolvedValue(user);
  mocks.listSchedules.mockResolvedValue([schedule]);
  mocks.createSchedule.mockResolvedValue(schedule);
  mocks.getSchedule.mockResolvedValue(schedule);
  mocks.updateSchedule.mockResolvedValue(schedule);
  mocks.deleteSchedule.mockResolvedValue(schedule);
  mocks.pauseSchedule.mockResolvedValue({ ...schedule, enabled: false, nextRunAt: null });
  mocks.resumeSchedule.mockResolvedValue(schedule);
  mocks.runNow.mockResolvedValue(runRow);
  mocks.listRuns.mockResolvedValue([runRow]);
  mocks.previewNextRuns.mockReturnValue(nextRuns);
  mocks.listScheduleOptions.mockResolvedValue(listOptions);
});

afterEach(() => vi.unstubAllEnvs());

describe("Schedules REST access", () => {
  const servicesCalled = () => Object.entries(mocks).filter(([name, mock]) => name !== "getAuthContext" && mock.mock.calls.length);

  it.each(accessCases)("%s is open to a user who isn't allow-listed only if it is a view", async (label, handler, method, path) => {
    mocks.getAuthContext.mockResolvedValue({ ...user, actorUuid: "someone-else" });
    const isView = VIEW_CASES.includes(label);
    expect((await handler(request(method, path), params)).status).toBe(isView ? 200 : 403);
    expect(servicesCalled()).toHaveLength(isView ? 1 : 0);
  });

  it.each(accessCases)("%s rejects agents and anonymous callers", async (_label, handler, method, path) => {
    mocks.getAuthContext.mockResolvedValue({ ...user, type: "agent", ownerUuid: "admin" });
    expect((await handler(request(method, path), params)).status).toBe(403);
    mocks.getAuthContext.mockResolvedValue(null);
    expect((await handler(request(method, path), params)).status).toBe(401);
    expect(servicesCalled()).toEqual([]);
  });
});

it("keeps a route that names no level closed to people who may not change schedules", async () => {
  mocks.getAuthContext.mockResolvedValue({ ...user, actorUuid: "someone-else" });
  const work = vi.fn();
  const handler = withScheduleAccess(undefined as never, work);
  expect((await handler(request("GET", "/new"), params)).status).toBe(403);
  expect(work).not.toHaveBeenCalled();
});

describe("Schedules options", () => {
  const plainUser = { ...user, actorUuid: "someone-else" };

  it.each(["/options?projectUuid=project", "/options?projectUuid="])("keeps %s, which only the editor needs, for people who may change schedules", async (path) => {
    mocks.getAuthContext.mockResolvedValue(plainUser);
    expect((await options(request("GET", path), params)).status).toBe(403);
    expect(mocks.listScheduleOptions).not.toHaveBeenCalled();
  });

  it("marks no project as editable for someone who may not change schedules", async () => {
    mocks.getAuthContext.mockResolvedValue(plainUser);
    const readable = await options(request("GET", "/options"), params);
    expect((await readable.json()).data).toEqual({
      projects: [{ uuid: "project", name: "QA", canEdit: false }], assignees: listOptions.assignees,
    });
    mocks.getAuthContext.mockResolvedValue(user);
    const editable = await options(request("GET", "/options"), params);
    expect((await editable.json()).data).toEqual(listOptions);
  });
});

describe("Schedules REST service contracts", () => {
  it.each(["https://other.example", null])("requires a trusted Origin before running a schedule (%s)", async (origin) => {
    const req = new NextRequest("http://localhost/api/schedules/schedule/run", {
      method: "POST", headers: origin ? { Origin: origin } : undefined,
    });
    expect((await run(req, params)).status).toBe(403);
    expect(mocks.runNow).not.toHaveBeenCalled();
  });

  it.each([
    ["https://chorus.test", "https://chorus.test", 200],
    ["localhost:8637", "null", 403],
    ["chorus.test", "null", 403],
    ["localhost:8637", "http://localhost", 200],
  ])("reads the configured address only as http or https: %s with Origin %s", async (configured, origin, status) => {
    vi.stubEnv("NEXTAUTH_URL", configured);
    const req = new NextRequest("http://localhost/api/schedules/schedule/run", { method: "POST", headers: { Origin: origin } });
    expect((await run(req, params)).status).toBe(status);
    expect(mocks.runNow).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it("filters schedules by project and serializes timestamps", async () => {
    const response = await list(request("GET", "?projectUuid=project"), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true, data: [{ uuid: "schedule", nextRunAt: "2026-12-06T13:00:00.000Z" }],
    });
    expect(mocks.listSchedules).toHaveBeenCalledWith("company", actor, { projectUuid: "project" });
  });

  it("lists all visible schedules without a project filter", async () => {
    expect((await list(request("GET", ""), params)).status).toBe(200);
    expect(mocks.listSchedules).toHaveBeenCalledWith("company", actor, { projectUuid: undefined });
  });

  it("creates a schedule from the REST payload", async () => {
    const response = await create(request("POST", "", scheduleInput), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { uuid: "schedule" } });
    expect(mocks.createSchedule).toHaveBeenCalledWith("company", actor, scheduleInput);
  });

  it("updates the deploy flag on its own", async () => {
    const response = await update(request("PATCH", "/schedule", { isDeploy: false }), params);
    expect(response.status).toBe(200);
    expect(mocks.updateSchedule).toHaveBeenCalledWith("company", actor, "schedule", { isDeploy: false });
  });

  it("updates the supplied fields only", async () => {
    const response = await update(request("PATCH", "/schedule", { name: "New name" }), params);
    expect(response.status).toBe(200);
    expect(mocks.updateSchedule).toHaveBeenCalledWith("company", actor, "schedule", { name: "New name" });
  });

  it.each([
    ["get", get, mocks.getSchedule, "GET", "/schedule", { uuid: "schedule" }],
    ["delete", remove, mocks.deleteSchedule, "DELETE", "/schedule", { uuid: "schedule" }],
    ["pause", pause, mocks.pauseSchedule, "POST", "/schedule/pause", { enabled: false, nextRunAt: null }],
    ["resume", resume, mocks.resumeSchedule, "POST", "/schedule/resume", { enabled: true }],
    ["run", run, mocks.runNow, "POST", "/schedule/run", { uuid: "run", taskUuid: "task" }],
    ["history", history, mocks.listRuns, "GET", "/schedule/runs", [{ uuid: "run", taskProjectUuid: "project" }]],
  ] as const)("%s applies the action to the authenticated company's schedule", async (_label, handler, service, method, path, data) => {
    const response = await handler(request(method, path), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data });
    expect(service).toHaveBeenCalledWith("company", actor, "schedule");
  });

  it("returns the three service-computed preview times", async () => {
    const response = await preview(request("POST", "/preview", { cron: "0 6 * * *", timezone: "America/Phoenix" }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, data: ["2026-12-06T13:00:00.000Z", "2026-12-07T13:00:00.000Z", "2026-12-08T13:00:00.000Z"],
    });
    expect(mocks.previewNextRuns).toHaveBeenCalledWith("company", actor, "0 6 * * *", "America/Phoenix");
  });

  it("returns options for the selected project", async () => {
    const response = await options(request("GET", "/options?projectUuid=project"), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: listOptions });
    expect(mocks.listScheduleOptions).toHaveBeenCalledWith("company", actor, "project");
  });

  it("preserves service validation errors", async () => {
    mocks.createSchedule.mockRejectedValue(new ApiError("BAD_REQUEST", "Schedule assignee must have editor access to the project"));
    const response = await create(request("POST", "", scheduleInput), params);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false, error: { code: "BAD_REQUEST", message: "Schedule assignee must have editor access to the project" },
    });
  });

  it("preserves project access errors from the service", async () => {
    mocks.runNow.mockRejectedValue(new ApiError("FORBIDDEN", "Insufficient project access", 403));
    expect((await run(request("POST", "/schedule/run"), params)).status).toBe(403);
  });

  it("rejects malformed JSON", async () => {
    const req = new NextRequest("http://localhost/api/schedules", {
      method: "POST", body: "{", headers: { Origin: "http://localhost" },
    });
    const response = await create(req, params);
    expect(response.status).toBe(400);
    expect(mocks.createSchedule).not.toHaveBeenCalled();
  });

  it("rejects a structurally invalid template before calling the service", async () => {
    const response = await create(request("POST", "", {
      ...scheduleInput, template: { title: null, acceptanceCriteriaItems: [] },
    }), params);
    expect(response.status).toBe(400);
    expect(mocks.createSchedule).not.toHaveBeenCalled();
  });

  it("rejects a request to move a schedule to another project", async () => {
    const response = await update(request("PATCH", "/schedule", { projectUuid: "other" }), params);
    expect(response.status).toBe(400);
    expect(mocks.updateSchedule).not.toHaveBeenCalled();
  });
});
