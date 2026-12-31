import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";
import { GET as list, POST as create } from "../route";
import { DELETE as remove, GET as get, PATCH as update } from "../[uuid]/route";
import { POST as pause } from "../[uuid]/pause/route";
import { POST as resume } from "../[uuid]/resume/route";
import { POST as run } from "../[uuid]/run/route";
import { POST as preview } from "../preview/route";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  listAtJobs: vi.fn(),
  createAtJob: vi.fn(),
  getAtJob: vi.fn(),
  updateAtJob: vi.fn(),
  deleteAtJob: vi.fn(),
  pauseAtJob: vi.fn(),
  resumeAtJob: vi.fn(),
  resolveAtJobTime: vi.fn(),
  runAtJobNow: vi.fn(),
  transaction: vi.fn(),
}));
const actual = vi.hoisted(() => ({} as typeof import("@/services/at-job.service")));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: mocks.getAuthContext,
}));
// Validation tests run the real service, which must reject before any database write.
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/services/at-job.service", async (importOriginal) => {
  Object.assign(actual, await importOriginal<typeof import("@/services/at-job.service")>());
  return {
    listAtJobs: mocks.listAtJobs,
    createAtJob: mocks.createAtJob,
    getAtJob: mocks.getAtJob,
    updateAtJob: mocks.updateAtJob,
    deleteAtJob: mocks.deleteAtJob,
    pauseAtJob: mocks.pauseAtJob,
    resumeAtJob: mocks.resumeAtJob,
    resolveAtJobTime: mocks.resolveAtJobTime,
  };
});
vi.mock("@/services/at-job-runner.service", () => ({ runAtJobNow: mocks.runAtJobNow }));

const user = { type: "user", companyUuid: "company", actorUuid: "admin" };
const actor = { type: "user", uuid: "admin" };
const uuid = "at-job";
const params = { params: Promise.resolve({ uuid }) };
const now = new Date("2026-12-05T15:00:00Z");
const runAt = new Date("2026-12-06T16:00:00Z");
const atJobInput = {
  projectUuid: "project",
  name: "Release check",
  when: "tomorrow 9am",
  timezone: "America/Phoenix",
  assigneeUuid: "agent",
  template: { title: "Check", acceptanceCriteriaItems: [{ description: "Check release" }] },
};
const atJob = {
  ...atJobInput,
  uuid,
  companyUuid: user.companyUuid,
  runAt,
  enabled: true,
  state: "pending",
  lastError: null,
  createdByType: "user",
  createdByUuid: "admin",
  createdAt: now,
  updatedAt: now,
};
const resolved = {
  instant: runAt, timezone: "America/Phoenix", wallClock: "2026-12-06T09:00:00",
  requestedWallClock: "2026-12-06T09:00:00", adjustment: "none",
};

function request(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost/api/at-jobs${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: "http://localhost" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const accessCases = [
  ["GET /", list, "GET", ""],
  ["POST /", create, "POST", ""],
  ["GET /[uuid]", get, "GET", "/at-job"],
  ["PATCH /[uuid]", update, "PATCH", "/at-job"],
  ["DELETE /[uuid]", remove, "DELETE", "/at-job"],
  ["POST /[uuid]/pause", pause, "POST", "/at-job/pause"],
  ["POST /[uuid]/resume", resume, "POST", "/at-job/resume"],
  ["POST /[uuid]/run", run, "POST", "/at-job/run"],
  ["POST /preview", preview, "POST", "/preview"],
] as const;

/** What a user who may not change schedules can still call. */
const VIEW_CASES: string[] = ["GET /", "GET /[uuid]"];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "admin");
  mocks.getAuthContext.mockResolvedValue(user);
  mocks.listAtJobs.mockResolvedValue([atJob]);
  mocks.createAtJob.mockResolvedValue({ atJob, resolved });
  mocks.getAtJob.mockResolvedValue(atJob);
  mocks.updateAtJob.mockResolvedValue({ atJob, resolved: null });
  mocks.deleteAtJob.mockResolvedValue(atJob);
  mocks.pauseAtJob.mockResolvedValue({ ...atJob, enabled: false });
  mocks.resumeAtJob.mockResolvedValue(atJob);
  mocks.resolveAtJobTime.mockImplementation(actual.resolveAtJobTime);
  mocks.runAtJobNow.mockResolvedValue({ outcome: "created", taskUuid: "task", taskProjectUuid: "project" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("At jobs REST access", () => {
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

  it.each(["https://other.example", null])("requires a trusted Origin before running an at job (%s)", async (origin) => {
    const req = new NextRequest("http://localhost/api/at-jobs/at-job/run", {
      method: "POST", headers: origin ? { Origin: origin } : undefined,
    });
    expect((await run(req, params)).status).toBe(403);
    expect(mocks.runAtJobNow).not.toHaveBeenCalled();
  });
});

describe("At jobs REST service contracts", () => {
  it("filters at jobs by project and state and serializes timestamps", async () => {
    const response = await list(request("GET", "?projectUuid=project&state=missed"), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true, data: [{ uuid, runAt: "2026-12-06T16:00:00.000Z" }],
    });
    expect(mocks.listAtJobs).toHaveBeenCalledWith("company", actor, { projectUuid: "project", state: "missed" });
  });

  it("lists all visible at jobs without filters", async () => {
    expect((await list(request("GET", ""), params)).status).toBe(200);
    expect(mocks.listAtJobs).toHaveBeenCalledWith("company", actor, { projectUuid: undefined, state: undefined });
  });

  it("creates an at job from the REST payload", async () => {
    const response = await create(request("POST", "", atJobInput), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true, data: { atJob: { uuid }, resolved: { instant: "2026-12-06T16:00:00.000Z" } },
    });
    expect(mocks.createAtJob).toHaveBeenCalledWith("company", actor, atJobInput);
  });

  it("updates the supplied fields only", async () => {
    const response = await update(request("PATCH", "/at-job", { local: "2026-12-07T10:00", timezone: "UTC" }), params);
    expect(response.status).toBe(200);
    expect(mocks.updateAtJob).toHaveBeenCalledWith("company", actor, uuid, { local: "2026-12-07T10:00", timezone: "UTC" });
  });

  it.each([
    ["get", get, mocks.getAtJob, "GET", "/at-job", { uuid }],
    ["delete", remove, mocks.deleteAtJob, "DELETE", "/at-job", { uuid }],
    ["pause", pause, mocks.pauseAtJob, "POST", "/at-job/pause", { enabled: false }],
    ["resume", resume, mocks.resumeAtJob, "POST", "/at-job/resume", { enabled: true }],
    ["run", run, mocks.runAtJobNow, "POST", "/at-job/run", { outcome: "created", taskUuid: "task" }],
  ] as const)("%s applies the action to the authenticated company's at job", async (_label, handler, service, method, path, data) => {
    const response = await handler(request(method, path), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data });
    expect(service).toHaveBeenCalledWith("company", actor, uuid);
  });

  it("previews the server-resolved time without saving", async () => {
    const response = await preview(request("POST", "/preview", { when: "tomorrow 9am", timezone: "America/Phoenix" }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true, data: { ...resolved, instant: "2026-12-06T16:00:00.000Z" },
    });
    expect(mocks.resolveAtJobTime).toHaveBeenCalledWith("company", actor, { when: "tomorrow 9am", timezone: "America/Phoenix" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["a past time", { local: "2026-12-04T09:00", timezone: "America/Phoenix" }, "past"],
    ["an invalid zone", { when: "tomorrow 9am", timezone: "America/Atlantis" }, "timezone"],
    ["an unparseable phrase", { when: "whenever", timezone: "America/Phoenix" }, "when"],
  ])("rejects %s with a 400 and reason on preview and create", async (_label, time, reason) => {
    mocks.createAtJob.mockImplementation(actual.createAtJob);
    const body = { ...atJobInput, when: undefined, ...time };
    for (const response of [
      await preview(request("POST", "/preview", time), params),
      await create(request("POST", "", body), params),
    ]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        success: false, error: { code: "BAD_REQUEST", details: { reason } },
      });
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects an instant field; clients send text the server resolves", async () => {
    const response = await create(request("POST", "", { ...atJobInput, runAt: runAt.toISOString() }), params);
    expect(response.status).toBe(400);
    expect(mocks.createAtJob).not.toHaveBeenCalled();
  });

  it("preserves service validation errors", async () => {
    mocks.createAtJob.mockRejectedValue(new ApiError("BAD_REQUEST", "Schedule assignee must have editor access to the project"));
    const response = await create(request("POST", "", atJobInput), params);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false, error: { code: "BAD_REQUEST", message: "Schedule assignee must have editor access to the project" },
    });
  });

  it.each([
    ["not found", new ApiError("NOT_FOUND", "At job not found", 404), 404],
    ["forbidden", new ApiError("FORBIDDEN", "Insufficient project access", 403), 403],
  ])("preserves project access errors from the service (%s)", async (_label, error, status) => {
    mocks.runAtJobNow.mockRejectedValue(error);
    expect((await run(request("POST", "/at-job/run"), params)).status).toBe(status);
  });

  it("rejects malformed JSON", async () => {
    const req = new NextRequest("http://localhost/api/at-jobs", {
      method: "POST", body: "{", headers: { Origin: "http://localhost" },
    });
    expect((await create(req, params)).status).toBe(400);
    expect(mocks.createAtJob).not.toHaveBeenCalled();
  });

  it("rejects a structurally invalid template before calling the service", async () => {
    const response = await create(request("POST", "", {
      ...atJobInput, template: { title: null, acceptanceCriteriaItems: [] },
    }), params);
    expect(response.status).toBe(400);
    expect(mocks.createAtJob).not.toHaveBeenCalled();
  });

  it("rejects a request to move an at job to another project", async () => {
    const response = await update(request("PATCH", "/at-job", { projectUuid: "other" }), params);
    expect(response.status).toBe(400);
    expect(mocks.updateAtJob).not.toHaveBeenCalled();
  });
});
