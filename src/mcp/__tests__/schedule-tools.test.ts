import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_PRESETS } from "@/lib/authz/presets";
import type { AgentAuthContext } from "@/types/auth";
import type { Schedule, ScheduleRun } from "@/generated/prisma/client";

const db = vi.hoisted(() => ({
  agent: { findFirst: vi.fn() },
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  projectMember: { findFirst: vi.fn(), findUnique: vi.fn() },
  schedule: {
    count: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  scheduleRun: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/services/project-access-preview.service", () => ({ lockProjectAccess: vi.fn() }));
vi.mock("@/services/task.service", () => ({ assertAssigneeProjectAccess: vi.fn() }));
vi.mock("@/services/schedule-runner.service", () => ({ runNow: vi.fn() }));

import { createMcpServer } from "../server";
import { TOOL_PROJECT_ACCESS_OVERRIDES } from "../tools/permission-map";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { runNow } from "@/services/schedule-runner.service";

const companyUuid = "company-1";
const actorUuid = "agent-1";
const projectUuid = "3ee7c759-5002-42c2-bda0-494483259c55";
const privateProjectUuid = "3ee7c759-5002-42c2-bda0-494483259c56";
const otherProjectUuid = "3ee7c759-5002-42c2-bda0-494483259c57";
const assigneeUuid = "57f38772-e976-482b-97b9-fcf710ab17f5";
const scheduleUuid = "95142707-a473-4f48-8aba-faa50b981a75";
const privateScheduleUuid = "95142707-a473-4f48-8aba-faa50b981a76";
const otherScheduleUuid = "95142707-a473-4f48-8aba-faa50b981a77";
const missingScheduleUuid = "95142707-a473-4f48-8aba-faa50b981a78";
const now = new Date("2026-12-05T15:00:00.000Z");
const nextRun = new Date("2026-12-05T22:00:00.000Z");
const input = {
  projectUuid,
  assigneeUuid,
  name: "QA sweep",
  cron: "0 6,15 * * *",
  timezone: "America/Phoenix",
  template: {
    title: "QA sweep {{datetime}}",
    acceptanceCriteriaItems: [{ description: "Record the sweep result", required: true }],
  },
};
const publicSchedule: Schedule = {
  ...input,
  uuid: scheduleUuid,
  companyUuid,
  enabled: true,
  nextRunAt: nextRun,
  lastRunAt: null,
  lastRunOutcome: null,
  lastTaskUuid: null,
  createdByType: "agent",
  createdByUuid: actorUuid,
  createdAt: now,
  updatedAt: now,
};
const manualRun: ScheduleRun = {
  uuid: "manual-run",
  companyUuid,
  scheduleUuid,
  scheduledFor: now,
  startedAt: now,
  outcome: "skipped",
  trigger: "manual",
  taskUuid: null,
  missedCount: null,
  error: null,
};
const projects = [
  { uuid: projectUuid, companyUuid, visibility: "public" },
  { uuid: privateProjectUuid, companyUuid, visibility: "private" },
  { uuid: otherProjectUuid, companyUuid: "company-2", visibility: "public" },
];
const toolNames = [
  "chorus_admin_create_schedule",
  "chorus_admin_update_schedule",
  "chorus_admin_delete_schedule",
  "chorus_admin_pause_schedule",
  "chorus_admin_resume_schedule",
  "chorus_admin_run_schedule_now",
  "chorus_list_schedules",
  "chorus_get_schedule",
];

function agent(permissions: AgentAuthContext["permissions"]): AgentAuthContext {
  return { type: "agent", actorUuid, companyUuid, permissions, roles: [], agentName: "Test agent" };
}

async function withClient<T>(auth: AgentAuthContext, run: (client: Client) => Promise<T>) {
  const server = createMcpServer(auth);
  const client = new Client({ name: "schedule-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  return CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
}

async function callJson(client: Client, name: string, args?: Record<string, unknown>): Promise<unknown> {
  const result = await callTool(client, name, args);
  const [item] = result.content;
  expect(result.isError, item?.type === "text" ? item.text : undefined).toBeFalsy();
  if (item?.type !== "text") throw new Error("Missing MCP text content");
  return JSON.parse(item.text);
}

const admin = () => agent([...ROLE_PRESETS.admin_agent]);

let schedules: Schedule[];
type ScheduleFilter = { companyUuid: string; projectUuid: { in: string[] } };

function filteredSchedules(where: ScheduleFilter) {
  return schedules.filter((schedule) => schedule.companyUuid === where.companyUuid &&
    where.projectUuid.in.includes(schedule.projectUuid));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  schedules = [
    publicSchedule,
    { ...publicSchedule, uuid: privateScheduleUuid, projectUuid: privateProjectUuid, name: "Private sweep" },
    { ...publicSchedule, uuid: otherScheduleUuid, projectUuid: otherProjectUuid, companyUuid: "company-2", name: "Other company's sweep" },
  ];

  db.agent.findFirst.mockResolvedValue({ ownerUuid: null });
  db.project.findFirst.mockImplementation(async ({ where }) =>
    projects.find((project) => project.uuid === where.uuid && project.companyUuid === where.companyUuid) ?? null);
  db.project.findMany.mockImplementation(async ({ where }) =>
    projects.filter((project) => project.companyUuid === where.companyUuid &&
      where.OR.some(({ visibility }: { visibility: { not: string } }) => project.visibility !== visibility.not)));
  db.schedule.findFirst.mockImplementation(async ({ where }) =>
    schedules.find((schedule) => schedule.uuid === where.uuid && schedule.companyUuid === where.companyUuid) ?? null);
  db.schedule.count.mockImplementation(async ({ where }) => filteredSchedules(where).length);
  db.schedule.findMany.mockImplementation(async ({ where, skip, take }) =>
    filteredSchedules(where)
      .sort((left, right) => left.name.localeCompare(right.name) || left.uuid.localeCompare(right.uuid))
      .slice(skip, skip + take));
  db.scheduleRun.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (operation) => operation(db));
  db.$queryRaw.mockImplementation(async (query: TemplateStringsArray) =>
    query.join("").includes('FROM "Agent"') ? [{ roles: [], permissions: ["task:write"], ownerUuid: null }] : []);
  vi.mocked(runNow).mockResolvedValue(manualRun);
});

afterEach(() => vi.useRealTimers());

describe("MCP schedule tools", () => {
  it("only lists the eight tools for agents with project:admin", async () => {
    await withClient(admin(), async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(toolNames));
    });

    await withClient(agent(["project:read", "project:write", "task:admin"]), async (client) => {
      const { tools } = await client.listTools();
      const visibleNames = tools.map(({ name }) => name);
      for (const name of toolNames) expect(visibleNames).not.toContain(name);
    });
  });

  it("creates a schedule using service defaults and the authenticated creator", async () => {
    db.schedule.create.mockImplementation(async ({ data }) => ({ uuid: scheduleUuid, ...data }));
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_create_schedule", input)).toEqual({
        ...input,
        uuid: scheduleUuid,
        companyUuid,
        createdByType: "agent",
        createdByUuid: actorUuid,
        enabled: true,
        nextRunAt: nextRun.toISOString(),
      });
    });
  });

  it.each([
    [{ cron: "0 0 0 * * *" }, "five-field cron expression"],
    [{ timezone: "America/Atlantis" }, "valid IANA time zone"],
  ])("returns the service validation error for %j", async (overrides, message) => {
    await withClient(admin(), async (client) => {
      const result = await callTool(client, "chorus_admin_create_schedule", { ...input, ...overrides });
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining(message) });
      expect(db.schedule.create).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["chorus_admin_update_schedule", { name: " Retitled sweep " }, { name: "Retitled sweep" }],
    ["chorus_admin_pause_schedule", {}, { enabled: false, nextRunAt: null }],
    ["chorus_admin_resume_schedule", {}, { enabled: true, nextRunAt: nextRun.toISOString() }],
  ])("round-trips %s through the schedule service", async (name, overrides, expected) => {
    if (name === "chorus_admin_resume_schedule") {
      db.schedule.findFirst.mockResolvedValue({ ...publicSchedule, enabled: false, nextRunAt: null });
    }
    db.schedule.update.mockImplementation(async ({ data }) => ({ ...publicSchedule, ...data }));
    await withClient(admin(), async (client) => {
      expect(await callJson(client, name, { scheduleUuid, ...overrides })).toMatchObject({ uuid: scheduleUuid, ...expected });
      expect(db.schedule.update).toHaveBeenCalledWith(expect.objectContaining({ where: { companyUuid, uuid: scheduleUuid } }));
    });
  });

  it("deletes the schedule through the service", async () => {
    db.schedule.delete.mockResolvedValue(publicSchedule);
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_delete_schedule", { scheduleUuid })).toMatchObject({ uuid: scheduleUuid });
      expect(db.schedule.delete).toHaveBeenCalledWith({ where: { companyUuid, uuid: scheduleUuid } });
    });
  });

  it("passes the authenticated actor and schedule to the manual runner", async () => {
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_run_schedule_now", { scheduleUuid })).toEqual({
        ...manualRun, scheduledFor: now.toISOString(), startedAt: now.toISOString(),
      });
      expect(runNow).toHaveBeenCalledExactlyOnceWith(
        companyUuid, { type: "agent", uuid: actorUuid, requireManagement: true }, scheduleUuid,
      );
    });
  });

  it("gets the schedule and at most the 20 newest runs through the service", async () => {
    const runs = Array.from({ length: 21 }, (_, index): ScheduleRun => ({
      ...manualRun,
      uuid: `run-${index}`,
      scheduledFor: new Date(now.getTime() - index * 60_000),
      startedAt: new Date(now.getTime() - index * 60_000),
    }));
    db.scheduleRun.findMany.mockResolvedValue(runs);
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_get_schedule", { scheduleUuid })).toMatchObject({
        schedule: { uuid: scheduleUuid },
        runs: runs.slice(0, 20).map(({ uuid }) => ({ uuid })),
        total: runs.length,
        returned: 20,
      });
      expect(db.scheduleRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { companyUuid, scheduleUuid },
        orderBy: [{ startedAt: "desc" }, { scheduledFor: "desc" }],
      }));
    });
  });

  it("lists only accessible schedules with or without a project filter", async () => {
    expect(TOOL_PROJECT_ACCESS_OVERRIDES.chorus_list_schedules).toEqual({ scope: "filtered" });
    await withClient(admin(), async (client) => {
      const expected = { schedules: [{ uuid: scheduleUuid, projectUuid }], page: 1, pageSize: 20, total: 1, returned: 1 };
      expect(await callJson(client, "chorus_list_schedules")).toMatchObject(expected);
      expect(await callJson(client, "chorus_list_schedules", { projectUuid })).toMatchObject(expected);
      expect(await callJson(client, "chorus_list_schedules", { page: 2, pageSize: 1 })).toEqual({
        schedules: [], page: 2, pageSize: 1, total: 1, returned: 0,
      });
      const where = { companyUuid, projectUuid: { in: [projectUuid] } };
      expect(db.schedule.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where, skip: 1, take: 1 }));
      expect(db.schedule.count).toHaveBeenLastCalledWith({ where });
      expect(await callTool(client, "chorus_list_schedules", { projectUuid: privateProjectUuid }))
        .toMatchObject({ isError: true });
    });
  });

  it("returns history for an oversized schedule and allows fetching its full template separately", async () => {
    const template = { ...input.template, description: "Long tasks ".repeat(8_000) };
    db.schedule.findFirst.mockResolvedValue({ ...publicSchedule, template });
    db.scheduleRun.findMany.mockResolvedValue([manualRun]);

    await withClient(admin(), async (client) => {
      const history = await callJson(client, "chorus_get_schedule", { scheduleUuid });
      expect(history).toMatchObject({
        schedule: { uuid: scheduleUuid, name: input.name },
        scheduleCompacted: true,
        runs: [{ uuid: manualRun.uuid }],
        returned: 1,
      });
      expect(history).not.toHaveProperty("schedule.template");

      expect(await callJson(client, "chorus_get_schedule", { scheduleUuid, includeRuns: false }))
        .toMatchObject({ schedule: { uuid: scheduleUuid, template } });
      expect(db.scheduleRun.findMany).toHaveBeenCalledOnce();
    });
  });

  it("returns each accessible schedule exactly once across pages with long names", async () => {
    const longNames = Array.from({ length: 21 }, (_, index): Schedule => ({
      ...publicSchedule,
      uuid: `schedule-${index}`,
      name: `${String(index).padStart(2, "0")} ${"🔍".repeat(2_000)}`,
    }));
    schedules = [...schedules.filter((schedule) => schedule.uuid !== scheduleUuid), ...longNames];

    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_list_schedules")).toMatchObject({
        page: 1, pageSize: 20, returned: 20, total: 21,
        schedules: longNames.slice(0, 20).map(({ uuid }) => ({ uuid })),
      });
      expect(await callJson(client, "chorus_list_schedules", { page: 2 })).toMatchObject({
        page: 2, pageSize: 20, returned: 1, total: 21,
        schedules: [{ uuid: longNames[20].uuid }],
      });
    });
  });

  it("requires project management after locking even if preflight saw an admin", async () => {
    const ownerUuid = "schedule-owner";
    let role = "admin";
    db.agent.findFirst.mockResolvedValue({ ownerUuid });
    db.projectMember.findUnique.mockImplementation(async () => ({ role }));
    db.projectMember.findFirst.mockResolvedValue({ userUuid: "another-admin" });
    vi.mocked(lockProjectAccess).mockImplementation(async () => { role = "editor"; });

    await withClient({ ...admin(), ownerUuid }, async (client) => {
      expect(await callTool(client, "chorus_admin_pause_schedule", { scheduleUuid: privateScheduleUuid }))
        .toMatchObject({ isError: true, content: [{ type: "text", text: "Only project admins can manage this project" }] });
      expect(lockProjectAccess).toHaveBeenCalledExactlyOnceWith(db, companyUuid, privateProjectUuid);
      expect(db.schedule.update).not.toHaveBeenCalled();
    });
  });

  it("returns the same error for hidden and missing schedules before running a mutation", async () => {
    await withClient(admin(), async (client) => {
      const name = "chorus_admin_run_schedule_now";
      const hidden = await callTool(client, name, { scheduleUuid: privateScheduleUuid });
      const absent = await callTool(client, name, { scheduleUuid: missingScheduleUuid });
      expect(hidden).toEqual(absent);
      expect(hidden).toMatchObject({ isError: true, content: [{ type: "text", text: "Schedule not found" }] });
      expect(runNow).not.toHaveBeenCalled();
    });
  });
});
