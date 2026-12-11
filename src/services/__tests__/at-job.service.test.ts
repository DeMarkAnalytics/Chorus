import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-handler";
import { ProjectNotFoundError } from "@/services/project-access.service";

const db = vi.hoisted(() => ({
  agent: { findFirst: vi.fn() },
  atJob: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn(), delete: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const access = vi.hoisted(() => ({
  accessibleProjectUuids: vi.fn(),
  requireProjectAccess: vi.fn(),
  requireProjectOperation: vi.fn(),
}));
vi.mock("@/services/project-access.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/project-access.service")>(),
  ...access,
}));
vi.mock("@/services/local-user.service", () => ({ getUserAccountState: vi.fn() }));
vi.mock("@/services/project-access-preview.service", () => ({ lockProjectAccess: vi.fn() }));
vi.mock("@/services/task.service", () => ({
  assertAssigneeProjectAccess: vi.fn(),
  AssigneeAccessError: class extends Error {},
}));
const resolver = vi.hoisted(() => ({ spy: vi.fn(), original: null as unknown as (...args: never[]) => unknown }));
vi.mock("@/lib/at-time", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/at-time")>();
  resolver.original = original.resolveAtTime as never;
  return { ...original, resolveAtTime: resolver.spy };
});

import {
  createAtJob,
  deleteAtJob,
  dismissAtJob,
  getAtJob,
  listAtJobPage,
  listAtJobs,
  pauseAtJob,
  resolveAtTimeForApi,
  resumeAtJob,
  updateAtJob,
  type CreateAtJobInput,
} from "@/services/at-job.service";
import { AssigneeAccessError, assertAssigneeProjectAccess } from "@/services/task.service";

const company = "company";
const actor = { type: "user", uuid: "owner" } as const;
const now = new Date("2026-12-05T15:00:00Z"); // 08:00 in Phoenix (UTC-7, no DST)
const template = { title: "Renew cert", acceptanceCriteriaItems: [{ description: "Cert renewed" }] };
const normalizedTemplate = { title: "Renew cert", acceptanceCriteriaItems: [{ description: "Cert renewed", required: true }] };
const input: CreateAtJobInput = {
  name: " Renew cert ",
  projectUuid: "project",
  timezone: "America/Phoenix",
  assigneeUuid: "assignee",
  local: "2026-12-06T09:00",
  template,
};
const atJob = {
  uuid: "job",
  companyUuid: company,
  projectUuid: "project",
  name: "Renew cert",
  runAt: new Date("2026-12-06T16:00:00Z"),
  timezone: "America/Phoenix",
  enabled: true,
  state: "pending",
  assigneeUuid: "assignee",
  template: normalizedTemplate,
  lastError: null,
};
const missed = { ...atJob, state: "missed", lastError: "late" };
const forbidden = () => new ApiError("FORBIDDEN", "Insufficient project access", 403);

describe("at job service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    resolver.spy.mockImplementation(resolver.original);
    db.$transaction.mockImplementation((run) => run(db));
    db.$queryRaw.mockImplementation((sql: TemplateStringsArray) =>
      sql.join("").includes('FROM "Agent"') ? [{ roles: [], permissions: ["task:write"] }] : [],
    );
    db.atJob.findFirst.mockResolvedValue(atJob);
    db.atJob.findMany.mockResolvedValue([atJob]);
    db.atJob.count.mockResolvedValue(1);
    db.atJob.create.mockResolvedValue(atJob);
    db.atJob.update.mockResolvedValue(atJob);
    db.atJob.delete.mockResolvedValue(atJob);
    access.accessibleProjectUuids.mockResolvedValue(["project", "another"]);
  });
  afterEach(() => vi.useRealTimers());

  describe("create", () => {
    it("stores the resolved instant, zone, template and creator", async () => {
      await expect(createAtJob(company, actor, { ...input, timezone: " America/Phoenix " })).resolves.toMatchObject({ atJob });
      expect(db.atJob.create).toHaveBeenCalledWith({
        data: {
          companyUuid: company,
          projectUuid: "project",
          assigneeUuid: "assignee",
          name: "Renew cert",
          template: normalizedTemplate,
          runAt: new Date("2026-12-06T16:00:00Z"),
          timezone: "America/Phoenix",
          enabled: true,
          createdByType: "user",
          createdByUuid: "owner",
        },
      });
      expect(assertAssigneeProjectAccess).toHaveBeenCalledWith(company, { type: "agent", uuid: "assignee" }, "project", db);
    });

    it("returns what the time resolved to, including a DST adjustment", async () => {
      const { resolved } = await createAtJob(company, actor, { ...input, timezone: "America/New_York", local: "2027-03-14T02:30" });
      expect(resolved).toMatchObject({ adjustment: "gap-shifted", requestedWallClock: "2027-03-14T02:30:00", wallClock: "2027-03-14T03:30:00" });
      expect(db.atJob.create).toHaveBeenCalledWith({ data: expect.objectContaining({ runAt: resolved.instant }) });
    });

    it("resolves a phrase against the zone's wall clock", async () => {
      await createAtJob(company, actor, { ...input, local: undefined, when: "tomorrow 9am" });
      expect(db.atJob.create).toHaveBeenCalledWith({ data: expect.objectContaining({ runAt: new Date("2026-12-06T16:00:00Z") }) });
    });

    it("creates a paused job when asked", async () => {
      await createAtJob(company, actor, { ...input, enabled: false });
      expect(db.atJob.create).toHaveBeenCalledWith({ data: expect.objectContaining({ enabled: false }) });
    });

    it.each([
      [{ name: " " }, "name", "At job name is required"],
      [{ template: { ...template, title: " " } }, "title", "Scheduled task title is required"],
      [{ template: { ...template, acceptanceCriteriaItems: [] } }, "criteria", "At least one acceptance criterion"],
      [{ template: { ...template, storyPoints: -1 } }, "storyPoints", "between 0 and 1000"],
      [{ timezone: "America/Atlantis" }, "timezone", "valid IANA time zone"],
      [{ timezone: "+05:00" }, "timezone", "valid IANA time zone"],
      [{ local: "2026-12-05T07:00" }, "past", "in the past"],
      [{ local: undefined, when: "yesterday 9am" }, "past", "in the past"],
      [{ local: "2026-02-30T09:00" }, "when", "is not a date-time"],
      [{ local: undefined, when: "gibberish" }, "when", "Could not understand"],
      [{ local: undefined, when: undefined }, "when", "either a phrase"],
      [{ local: undefined, when: `tomorrow${" ".repeat(300)}x` }, "when", "longer than 200"],
      [{ local: "2026-12-06T09:00".padEnd(300, " ") }, "when", "longer than 200"],
      [{ local: undefined, when: 123 as never }, "when", "must be text"],
      [{ local: undefined, when: "in 100000 years" }, "when", "beyond the year 9999"],
      [{ local: "9999-12-31T23:59" }, "when", "beyond the year 9999"],
      [{ when: "tomorrow 9am" }, "when", "either a phrase"],
    ])("rejects invalid input %j", async (overrides, reason, message) => {
      await expect(createAtJob(company, actor, { ...input, ...overrides })).rejects.toMatchObject({
        status: 400, details: { reason }, message: expect.stringContaining(message),
      });
      expect(db.atJob.create).not.toHaveBeenCalled();
    });

    it.each([null, { roles: [], permissions: ["task:read"] }])("rejects invalid assignee %j", async (agent) => {
      db.$queryRaw.mockImplementation((sql: TemplateStringsArray) =>
        sql.join("").includes('FROM "Agent"') && agent ? [agent] : [],
      );
      await expect(createAtJob(company, actor, input)).rejects.toThrow("task:write");
      expect(db.atJob.create).not.toHaveBeenCalled();
    });

    it("rejects a task writer who lacks editor access to the project", async () => {
      vi.mocked(assertAssigneeProjectAccess).mockRejectedValue(new AssigneeAccessError());
      await expect(createAtJob(company, actor, input))
        .rejects.toMatchObject({ status: 400, message: expect.stringContaining("editor access") });
      expect(db.atJob.create).not.toHaveBeenCalled();
    });

    it("preserves unexpected assignee errors", async () => {
      const error = new Error("database unavailable");
      vi.mocked(assertAssigneeProjectAccess).mockRejectedValue(error);
      await expect(createAtJob(company, actor, input)).rejects.toBe(error);
    });

    it("rechecks project existence and editor access inside the transaction", async () => {
      access.requireProjectAccess.mockRejectedValueOnce(new ProjectNotFoundError());
      await expect(createAtJob(company, actor, input)).rejects.toMatchObject({ status: 404 });
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(createAtJob(company, actor, input)).rejects.toMatchObject({ status: 403 });
      expect(access.requireProjectAccess).toHaveBeenLastCalledWith(
        { companyUuid: company, type: "user", actorUuid: "owner" }, "project", "editor", db,
      );
      expect(db.atJob.create).not.toHaveBeenCalled();
    });

    it("requires project management when the actor asks for it", async () => {
      await createAtJob(company, { ...actor, requireManagement: true }, input);
      expect(access.requireProjectOperation).toHaveBeenCalledWith(expect.anything(), "project", "manage_project", db);
      expect(access.requireProjectAccess).not.toHaveBeenCalled();
    });

    it("resolves an agent actor's owner for access checks and rejects a stranger", async () => {
      db.agent.findFirst.mockResolvedValue({ ownerUuid: "human" });
      await createAtJob(company, { type: "agent", uuid: "agent" }, input);
      expect(access.requireProjectAccess).toHaveBeenCalledWith(
        { companyUuid: company, type: "agent", actorUuid: "agent", ownerUuid: "human" }, "project", "editor", db,
      );
      expect(db.atJob.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ createdByType: "agent", createdByUuid: "agent" }),
      });
      db.agent.findFirst.mockResolvedValue(null);
      await expect(createAtJob(company, { type: "agent", uuid: "ghost" }, input)).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("resolveAtTimeForApi", () => {
    it("rethrows failures that are not time errors", () => {
      const error = new Error("boom");
      resolver.spy.mockImplementation(() => { throw error; });
      expect(() => resolveAtTimeForApi({ local: "2026-12-06T09:00", timezone: "UTC" })).toThrow(error);
    });
  });

  describe("get and list", () => {
    it("gets within the company with viewer access", async () => {
      await expect(getAtJob(company, actor, "job")).resolves.toEqual(atJob);
      expect(db.atJob.findFirst).toHaveBeenCalledWith({ where: { uuid: "job", companyUuid: company } });
      expect(access.requireProjectAccess).toHaveBeenCalledWith(expect.anything(), "project", "viewer");
    });

    it("hides a job that is missing, in another company or in a project the caller cannot see", async () => {
      db.atJob.findFirst.mockResolvedValue(null);
      await expect(getAtJob("other", actor, "job")).rejects.toMatchObject({ status: 404, message: "At job not found" });
      db.atJob.findFirst.mockResolvedValue(atJob);
      access.requireProjectAccess.mockRejectedValueOnce(new ProjectNotFoundError());
      await expect(getAtJob(company, actor, "job")).rejects.toMatchObject({ status: 404, message: "At job not found" });
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(getAtJob(company, actor, "job")).rejects.toMatchObject({ status: 403 });
    });

    it("lists the caller's accessible projects, earliest first", async () => {
      await expect(listAtJobs(company, actor)).resolves.toEqual([atJob]);
      expect(db.atJob.findMany).toHaveBeenLastCalledWith({
        where: { companyUuid: company, projectUuid: { in: ["project", "another"] } },
        orderBy: [{ runAt: "asc" }, { uuid: "asc" }],
      });
    });

    it("filters by project, requiring viewer access to it", async () => {
      await listAtJobs(company, actor, { projectUuid: "project" });
      expect(access.requireProjectAccess).toHaveBeenCalledWith(expect.anything(), "project", "viewer");
      expect(db.atJob.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { companyUuid: company, projectUuid: { in: ["project"] } },
      }));
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(listAtJobs(company, actor, { projectUuid: "secret" })).rejects.toMatchObject({ status: 403 });
    });

    it.each([
      ["pending", { state: "pending", enabled: true }],
      ["paused", { state: "pending", enabled: false }],
      ["missed", { state: "missed" }],
    ] as const)("filters by state %s", async (state, expected) => {
      await listAtJobs(company, actor, { state });
      expect(db.atJob.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where: { companyUuid: company, projectUuid: { in: ["project", "another"] }, ...expected },
      }));
    });

    it("rejects an unknown state before querying", async () => {
      await expect(listAtJobs(company, actor, { state: "done" as never })).rejects.toMatchObject({ status: 400, details: { reason: "state" } });
      await expect(listAtJobs(company, actor, { state: "toString" as never })).rejects.toMatchObject({ status: 400 });
      expect(db.atJob.findMany).not.toHaveBeenCalled();
    });

    it("pages with a total under the same filter", async () => {
      await expect(listAtJobPage(company, actor, { state: "missed", projectUuid: "project", skip: 20, take: 10 }))
        .resolves.toEqual({ atJobs: [atJob], total: 1 });
      const where = { companyUuid: company, projectUuid: { in: ["project"] }, state: "missed" };
      expect(db.atJob.findMany).toHaveBeenCalledWith({ where, orderBy: [{ runAt: "asc" }, { uuid: "asc" }], skip: 20, take: 10 });
      expect(db.atJob.count).toHaveBeenCalledWith({ where });
    });
  });

  describe("update", () => {
    it("patches name, template and assignee without touching the time or state", async () => {
      db.atJob.findFirst.mockResolvedValue(missed);
      const patched = await updateAtJob(company, actor, "job", {
        name: " Renew certs ", template: { ...template, title: "Renew certs" }, assigneeUuid: "other-agent",
      });
      expect(db.atJob.update).toHaveBeenCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: {
          name: "Renew certs",
          template: { title: "Renew certs", acceptanceCriteriaItems: [{ description: "Cert renewed", required: true }] },
          assigneeUuid: "other-agent",
          enabled: undefined,
        },
      });
      expect(patched.resolved).toBeNull();
      expect(assertAssigneeProjectAccess).toHaveBeenCalledWith(company, { type: "agent", uuid: "other-agent" }, "project", db);
    });

    it("takes a new time from a phrase or an ISO date-time and clears the last error", async () => {
      const first = await updateAtJob(company, actor, "job", { when: "in 2 hours" });
      expect(first).toEqual({ atJob, resolved: expect.objectContaining({ instant: new Date("2026-12-05T17:00:00Z"), adjustment: "none" }) });
      expect(db.atJob.update).toHaveBeenLastCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: expect.objectContaining({
          runAt: new Date("2026-12-05T17:00:00Z"), timezone: "America/Phoenix", state: "pending", lastError: null,
        }),
      });
      await updateAtJob(company, actor, "job", { local: "2026-12-07T10:30", timezone: "Asia/Kolkata" });
      expect(db.atJob.update).toHaveBeenLastCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: expect.objectContaining({ runAt: new Date("2026-12-07T05:00:00Z"), timezone: "Asia/Kolkata" }),
      });
    });

    it("ignores a time zone equal to the current one, with or without a new time", async () => {
      await updateAtJob(company, actor, "job", { timezone: " America/Phoenix ", enabled: false });
      expect(db.atJob.update).toHaveBeenLastCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: { name: undefined, template: undefined, assigneeUuid: "assignee", enabled: false },
      });
      await updateAtJob(company, actor, "job", { timezone: "America/Phoenix", local: "2026-12-07T10:30" });
      expect(db.atJob.update).toHaveBeenLastCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: expect.objectContaining({ runAt: new Date("2026-12-07T17:30:00Z"), timezone: "America/Phoenix" }),
      });
    });

    it("re-arms a missed job to pending when its time changes", async () => {
      db.atJob.findFirst.mockResolvedValue(missed);
      await updateAtJob(company, actor, "job", { local: "2026-12-06T09:00" });
      expect(db.atJob.update).toHaveBeenCalledWith({
        where: { uuid: "job", companyUuid: company },
        data: expect.objectContaining({ state: "pending", lastError: null, runAt: new Date("2026-12-06T16:00:00Z") }),
      });
    });

    it("refuses a past time and a zone change without a time, and writes nothing", async () => {
      await expect(updateAtJob(company, actor, "job", { local: "2026-12-05T07:00" }))
        .rejects.toMatchObject({ status: 400, details: { reason: "past" } });
      await expect(updateAtJob(company, actor, "job", { timezone: "Asia/Tokyo" }))
        .rejects.toMatchObject({ status: 400, details: { reason: "timezone" } });
      await expect(updateAtJob(company, actor, "job", { when: "tomorrow", local: "2026-12-06T09:00" }))
        .rejects.toMatchObject({ status: 400, details: { reason: "when" } });
      await expect(updateAtJob(company, actor, "job", { name: " " }))
        .rejects.toMatchObject({ status: 400, details: { reason: "name" } });
      expect(db.atJob.update).not.toHaveBeenCalled();
    });

    it("validates the assignee and the project access on every patch", async () => {
      vi.mocked(assertAssigneeProjectAccess).mockRejectedValueOnce(new AssigneeAccessError());
      await expect(updateAtJob(company, actor, "job", { name: "x" })).rejects.toMatchObject({ status: 400 });
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(updateAtJob(company, actor, "job", { name: "x" })).rejects.toMatchObject({ status: 403 });
      access.requireProjectAccess.mockRejectedValueOnce(new ProjectNotFoundError());
      await expect(updateAtJob(company, actor, "job", { name: "x" })).rejects.toMatchObject({ status: 404, message: "At job not found" });
      expect(db.atJob.update).not.toHaveBeenCalled();
      db.atJob.findFirst.mockResolvedValue(null);
      await expect(updateAtJob(company, actor, "job", { name: "x" })).rejects.toMatchObject({ status: 404 });
    });

    it("pauses and resumes a pending job through enabled", async () => {
      await updateAtJob(company, actor, "job", { enabled: false });
      expect(db.atJob.update).toHaveBeenLastCalledWith({ where: { uuid: "job", companyUuid: company }, data: expect.objectContaining({ enabled: false }) });
      db.atJob.findFirst.mockResolvedValue({ ...atJob, enabled: false });
      await updateAtJob(company, actor, "job", { enabled: true });
      expect(db.atJob.update).toHaveBeenLastCalledWith({ where: { uuid: "job", companyUuid: company }, data: expect.objectContaining({ enabled: true }) });
    });

    it("refuses to change enabled on a missed job unless its time is edited", async () => {
      db.atJob.findFirst.mockResolvedValue(missed);
      await expect(updateAtJob(company, actor, "job", { enabled: false })).rejects.toMatchObject({ status: 400, details: { reason: "state" } });
      await updateAtJob(company, actor, "job", { enabled: true });
      await updateAtJob(company, actor, "job", { enabled: false, local: "2026-12-06T09:00" });
      expect(db.atJob.update).toHaveBeenCalledTimes(2);
    });
  });

  describe("pause, resume, delete and dismiss", () => {
    it("pauses and resumes under the editor access check", async () => {
      await pauseAtJob(company, actor, "job");
      expect(db.atJob.update).toHaveBeenLastCalledWith({ where: { uuid: "job", companyUuid: company }, data: { enabled: false } });
      await resumeAtJob(company, actor, "job");
      expect(db.atJob.update).toHaveBeenLastCalledWith({ where: { uuid: "job", companyUuid: company }, data: { enabled: true } });
      expect(access.requireProjectAccess).toHaveBeenLastCalledWith(expect.anything(), "project", "editor", db);
    });

    it("leaves resuming a stale paused job to the runner", async () => {
      db.atJob.findFirst.mockResolvedValue({ ...atJob, enabled: false, runAt: new Date("2026-12-01T00:00:00Z") });
      await resumeAtJob(company, actor, "job");
      expect(db.atJob.update).toHaveBeenCalledWith({ where: { uuid: "job", companyUuid: company }, data: { enabled: true } });
    });

    it("refuses to pause or resume a missed job", async () => {
      db.atJob.findFirst.mockResolvedValue(missed);
      await expect(pauseAtJob(company, actor, "job")).rejects.toMatchObject({ status: 400, details: { reason: "state" } });
      await expect(resumeAtJob(company, actor, "job")).rejects.toMatchObject({ status: 400, details: { reason: "state" } });
      expect(db.atJob.update).not.toHaveBeenCalled();
    });

    it("deletes a job in any state and takes the shared advisory lock", async () => {
      await deleteAtJob(company, actor, "job");
      db.atJob.findFirst.mockResolvedValue(missed);
      await deleteAtJob(company, actor, "job");
      expect(db.atJob.delete).toHaveBeenCalledTimes(2);
      expect(db.atJob.delete).toHaveBeenCalledWith({ where: { uuid: "job", companyUuid: company } });
      expect(db.$queryRaw.mock.calls.some(([sql]) => String(sql.join("")).includes("pg_advisory_xact_lock"))).toBe(true);
    });

    it("does not delete when the caller lacks access", async () => {
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(deleteAtJob(company, actor, "job")).rejects.toMatchObject({ status: 403 });
      expect(db.atJob.delete).not.toHaveBeenCalled();
    });

    it("dismisses only a missed job", async () => {
      await expect(dismissAtJob(company, actor, "job")).rejects.toMatchObject({ status: 400, details: { reason: "state" } });
      expect(db.atJob.delete).not.toHaveBeenCalled();
      db.atJob.findFirst.mockResolvedValue(missed);
      await dismissAtJob(company, actor, "job");
      expect(db.atJob.delete).toHaveBeenCalledWith({ where: { uuid: "job", companyUuid: company } });
    });

    it("does not dismiss without access", async () => {
      db.atJob.findFirst.mockResolvedValue(missed);
      access.requireProjectAccess.mockRejectedValueOnce(forbidden());
      await expect(dismissAtJob(company, actor, "job")).rejects.toMatchObject({ status: 403 });
      expect(db.atJob.delete).not.toHaveBeenCalled();
    });
  });
});
