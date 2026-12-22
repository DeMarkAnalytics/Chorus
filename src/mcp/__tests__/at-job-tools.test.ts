import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE_PRESETS } from "@/lib/authz/presets";
import type { AgentAuthContext } from "@/types/auth";
import type { AtJob } from "@/generated/prisma/client";

const db = vi.hoisted(() => ({
  agent: { findFirst: vi.fn() },
  project: { findFirst: vi.fn(), findMany: vi.fn() },
  projectMember: { findFirst: vi.fn(), findUnique: vi.fn() },
  atJob: {
    count: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const runner = vi.hoisted(() => ({ runAtJobNow: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/services/project-access-preview.service", () => ({ lockProjectAccess: vi.fn() }));
vi.mock("@/services/task.service", () => ({ assertAssigneeProjectAccess: vi.fn() }));
// Execution is covered by the runner's database tests; here we check routing and gating.
vi.mock("@/services/at-job-runner.service", () => runner);

import { createMcpServer } from "../server";
import { TOOL_PROJECT_ACCESS_OVERRIDES } from "../tools/permission-map";
import { lockProjectAccess } from "@/services/project-access-preview.service";

const companyUuid = "company-1";
const actorUuid = "agent-1";
const projectUuid = "3ee7c759-5002-42c2-bda0-494483259c55";
const privateProjectUuid = "3ee7c759-5002-42c2-bda0-494483259c56";
const otherProjectUuid = "3ee7c759-5002-42c2-bda0-494483259c57";
const assigneeUuid = "57f38772-e976-482b-97b9-fcf710ab17f5";
const atJobUuid = "95142707-a473-4f48-8aba-faa50b981a75";
const privateAtJobUuid = "95142707-a473-4f48-8aba-faa50b981a76";
const otherAtJobUuid = "95142707-a473-4f48-8aba-faa50b981a77";
const missingAtJobUuid = "95142707-a473-4f48-8aba-faa50b981a78";
// 08:00 in Phoenix (UTC-7, no DST).
const now = new Date("2026-12-05T15:00:00.000Z");
const tomorrowNine = new Date("2026-12-06T16:00:00.000Z");
const template = {
  title: "Release check {{date}}",
  acceptanceCriteriaItems: [{ description: "Record the result", required: true }],
};
const input = {
  projectUuid,
  assigneeUuid,
  name: "Release check",
  when: "tomorrow 9am",
  timezone: "America/Phoenix",
  template,
};
const publicAtJob: AtJob = {
  uuid: atJobUuid,
  companyUuid,
  projectUuid,
  assigneeUuid,
  name: "Release check",
  runAt: tomorrowNine,
  timezone: "America/Phoenix",
  enabled: true,
  state: "pending",
  template,
  lastError: null,
  createdByType: "agent",
  createdByUuid: actorUuid,
  createdAt: now,
  updatedAt: now,
};
const projects = [
  { uuid: projectUuid, companyUuid, visibility: "public" },
  { uuid: privateProjectUuid, companyUuid, visibility: "private" },
  { uuid: otherProjectUuid, companyUuid: "company-2", visibility: "public" },
];
const toolNames = [
  "chorus_preview_at_time",
  "chorus_admin_create_at_job",
  "chorus_admin_update_at_job",
  "chorus_admin_delete_at_job",
  "chorus_admin_pause_at_job",
  "chorus_admin_resume_at_job",
  "chorus_admin_run_at_job_now",
  "chorus_list_at_jobs",
  "chorus_get_at_job",
];

function agent(permissions: AgentAuthContext["permissions"]): AgentAuthContext {
  return { type: "agent", actorUuid, companyUuid, permissions, roles: [], agentName: "Test agent" };
}

async function withClient<T>(auth: AgentAuthContext, run: (client: Client) => Promise<T>) {
  const server = createMcpServer(auth);
  const client = new Client({ name: "at-job-test", version: "1.0.0" });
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

function errorText(result: Awaited<ReturnType<typeof callTool>>) {
  expect(result.isError).toBe(true);
  const [item] = result.content;
  return item?.type === "text" ? item.text : "";
}

const admin = () => agent([...ROLE_PRESETS.admin_agent]);

let atJobs: AtJob[];
type AtJobFilter = { companyUuid: string; projectUuid: { in: string[] }; state?: string; enabled?: boolean };

function filteredAtJobs(where: AtJobFilter) {
  return atJobs.filter((job) => job.companyUuid === where.companyUuid &&
    where.projectUuid.in.includes(job.projectUuid) &&
    (where.state === undefined || job.state === where.state) &&
    (where.enabled === undefined || job.enabled === where.enabled));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  atJobs = [
    publicAtJob,
    { ...publicAtJob, uuid: privateAtJobUuid, projectUuid: privateProjectUuid, name: "Private check" },
    { ...publicAtJob, uuid: otherAtJobUuid, projectUuid: otherProjectUuid, companyUuid: "company-2", name: "Other company's check" },
  ];

  db.agent.findFirst.mockResolvedValue({ ownerUuid: null });
  db.project.findFirst.mockImplementation(async ({ where }) =>
    projects.find((project) => project.uuid === where.uuid && project.companyUuid === where.companyUuid) ?? null);
  db.project.findMany.mockImplementation(async ({ where }) =>
    projects.filter((project) => project.companyUuid === where.companyUuid &&
      where.OR.some(({ visibility }: { visibility: { not: string } }) => project.visibility !== visibility.not)));
  db.atJob.findFirst.mockImplementation(async ({ where }) =>
    atJobs.find((job) => job.uuid === where.uuid && job.companyUuid === where.companyUuid) ?? null);
  db.atJob.count.mockImplementation(async ({ where }) => filteredAtJobs(where).length);
  db.atJob.findMany.mockImplementation(async ({ where, skip, take }) =>
    filteredAtJobs(where)
      .sort((left, right) => left.runAt.getTime() - right.runAt.getTime() || left.uuid.localeCompare(right.uuid))
      .slice(skip, skip + take));
  db.$transaction.mockImplementation(async (operation) => operation(db));
  db.$queryRaw.mockImplementation(async (query: TemplateStringsArray) =>
    query.join("").includes('FROM "Agent"') ? [{ roles: [], permissions: ["task:write"], ownerUuid: null }] : []);
});

afterEach(() => vi.useRealTimers());

describe("MCP at job tools", () => {
  it("only lists the at job tools for agents with project:admin", async () => {
    await withClient(admin(), async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(toolNames));
    });

    await withClient(agent(["project:read", "project:write", "task:admin"]), async (client) => {
      const visibleNames = (await client.listTools()).tools.map(({ name }) => name);
      for (const name of toolNames) expect(visibleNames).not.toContain(name);
    });
  });

  it("previews a phrase through resolveAtTime without saving", async () => {
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_preview_at_time", { when: "tomorrow 9am", timezone: "America/Phoenix" })).toEqual({
        instant: tomorrowNine.toISOString(),
        timezone: "America/Phoenix",
        wallClock: "2026-12-06T09:00:00",
        requestedWallClock: "2026-12-06T09:00:00",
        adjustment: "none",
      });
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("reports a DST gap shift in the preview", async () => {
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_preview_at_time", { local: "2027-03-14T02:30", timezone: "America/New_York" }))
        .toMatchObject({ adjustment: "gap-shifted", wallClock: "2027-03-14T03:30:00", requestedWallClock: "2027-03-14T02:30:00" });
    });
  });

  it("creates an at job at the server-resolved instant for the authenticated creator", async () => {
    db.atJob.create.mockImplementation(async ({ data }) => ({ uuid: atJobUuid, ...data }));
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_create_at_job", input)).toMatchObject({
        atJob: {
          uuid: atJobUuid, companyUuid, projectUuid, assigneeUuid, name: "Release check",
          runAt: tomorrowNine.toISOString(), timezone: "America/Phoenix", enabled: true,
          createdByType: "agent", createdByUuid: actorUuid,
        },
        resolved: { instant: tomorrowNine.toISOString(), adjustment: "none" },
      });
    });
  });

  it.each([
    ["a past time", { when: undefined, local: "2026-12-04T09:00" }, "past"],
    ["an invalid zone", { timezone: "America/Atlantis" }, "valid IANA time zone"],
    ["both a phrase and a date-time", { local: "2026-12-06T09:00" }, "either a phrase"],
  ])("rejects %s on create and preview before touching the database", async (_label, overrides, message) => {
    await withClient(admin(), async (client) => {
      const created = await callTool(client, "chorus_admin_create_at_job", { ...input, ...overrides });
      expect(errorText(created)).toContain(message);
      const { when, local, timezone }: { when?: string; local?: string; timezone: string } = { ...input, ...overrides };
      const previewed = await callTool(client, "chorus_preview_at_time", { when, local, timezone });
      expect(errorText(previewed)).toContain(message);
    });
    expect(db.atJob.create).not.toHaveBeenCalled();
  });

  it.each([
    ["chorus_admin_create_at_job", () => ({ ...input, runAt: tomorrowNine.toISOString() })],
    ["chorus_admin_update_at_job", () => ({ atJobUuid, name: "Renamed", runAt: tomorrowNine.toISOString() })],
    ["chorus_preview_at_time", () => ({ when: "tomorrow 9am", timezone: "America/Phoenix", runAt: tomorrowNine.toISOString() })],
  ])("rejects a client-computed runAt on %s instead of stripping it", async (name, args) => {
    await withClient(admin(), async (client) => {
      expect(errorText(await callTool(client, name, args()))).toContain("runAt");
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.atJob.create).not.toHaveBeenCalled();
    expect(db.atJob.update).not.toHaveBeenCalled();
  });

  it("rejects a past time on update and leaves the job unchanged", async () => {
    await withClient(admin(), async (client) => {
      const result = await callTool(client, "chorus_admin_update_at_job", { atJobUuid, local: "2026-12-04T09:00" });
      expect(errorText(result)).toContain("past");
    });
    expect(db.atJob.update).not.toHaveBeenCalled();
  });

  it("re-resolves the time on update and re-arms a missed job", async () => {
    db.atJob.findFirst.mockResolvedValue({ ...publicAtJob, state: "missed", lastError: "boom" });
    db.atJob.update.mockImplementation(async ({ data }) => ({ ...publicAtJob, ...data }));
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_update_at_job", { atJobUuid, when: "in 2 hours" })).toMatchObject({
        atJob: { uuid: atJobUuid, state: "pending", lastError: null, runAt: "2026-12-05T17:00:00.000Z" },
        resolved: { instant: "2026-12-05T17:00:00.000Z" },
      });
    });
  });

  it.each([
    ["chorus_admin_update_at_job", { name: " Renamed " }, { atJob: { uuid: atJobUuid, name: "Renamed" }, resolved: null }],
    ["chorus_admin_pause_at_job", {}, { uuid: atJobUuid, enabled: false }],
    ["chorus_admin_resume_at_job", {}, { uuid: atJobUuid, enabled: true }],
  ])("round-trips %s through the at job service", async (name, overrides, expected) => {
    db.atJob.update.mockImplementation(async ({ data }) => ({ ...publicAtJob, ...data }));
    await withClient(admin(), async (client) => {
      expect(await callJson(client, name, { atJobUuid, ...overrides })).toMatchObject(expected);
      expect(db.atJob.update).toHaveBeenCalledWith(expect.objectContaining({ where: { companyUuid, uuid: atJobUuid } }));
    });
  });

  it("refuses to pause a missed job", async () => {
    db.atJob.findFirst.mockResolvedValue({ ...publicAtJob, state: "missed" });
    await withClient(admin(), async (client) => {
      expect(errorText(await callTool(client, "chorus_admin_pause_at_job", { atJobUuid }))).toContain("missed at job cannot be paused");
    });
    expect(db.atJob.update).not.toHaveBeenCalled();
  });

  it("deletes the at job through the service", async () => {
    db.atJob.delete.mockResolvedValue(publicAtJob);
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_delete_at_job", { atJobUuid })).toMatchObject({ uuid: atJobUuid });
    });
    expect(db.atJob.delete).toHaveBeenCalledWith({ where: { companyUuid, uuid: atJobUuid } });
  });

  it("runs the job now through the runner as a managing actor", async () => {
    runner.runAtJobNow.mockResolvedValue({ outcome: "created", taskUuid: "task-1", taskProjectUuid: projectUuid });
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_admin_run_at_job_now", { atJobUuid })).toEqual({
        outcome: "created", taskUuid: "task-1", taskProjectUuid: projectUuid,
      });
    });
    expect(runner.runAtJobNow).toHaveBeenCalledExactlyOnceWith(
      companyUuid, { type: "agent", uuid: actorUuid, requireManagement: true }, atJobUuid,
    );
  });

  it("gets the at job with its template", async () => {
    await withClient(admin(), async (client) => {
      expect(await callJson(client, "chorus_get_at_job", { atJobUuid })).toMatchObject({ uuid: atJobUuid, template });
    });
  });

  it("lists only accessible at jobs, with project and state filters", async () => {
    expect(TOOL_PROJECT_ACCESS_OVERRIDES.chorus_list_at_jobs).toEqual({ scope: "filtered" });
    await withClient(admin(), async (client) => {
      const expected = { atJobs: [{ uuid: atJobUuid, projectUuid, state: "pending" }], page: 1, pageSize: 20, total: 1, returned: 1 };
      expect(await callJson(client, "chorus_list_at_jobs")).toMatchObject(expected);
      expect(await callJson(client, "chorus_list_at_jobs", { projectUuid, state: "pending" })).toMatchObject(expected);
      expect(db.atJob.count).toHaveBeenLastCalledWith({
        where: { companyUuid, projectUuid: { in: [projectUuid] }, state: "pending", enabled: true },
      });
      expect(await callJson(client, "chorus_list_at_jobs", { state: "missed" })).toMatchObject({ atJobs: [], total: 0 });
      expect(await callTool(client, "chorus_list_at_jobs", { state: "done" })).toMatchObject({ isError: true });
      expect(await callTool(client, "chorus_list_at_jobs", { projectUuid: privateProjectUuid }))
        .toMatchObject({ isError: true });
    });
  });

  it.each(["chorus_admin_pause_at_job", "chorus_admin_run_at_job_now"])(
    "requires project management for %s",
    async (name) => {
      const ownerUuid = "at-job-owner";
      db.agent.findFirst.mockResolvedValue({ ownerUuid });
      db.projectMember.findUnique.mockResolvedValue({ role: "editor" });
      db.projectMember.findFirst.mockResolvedValue({ userUuid: "another-admin" });

      await withClient({ ...admin(), ownerUuid }, async (client) => {
        expect(await callTool(client, name, { atJobUuid: privateAtJobUuid }))
          .toMatchObject({ isError: true, content: [{ type: "text", text: "Only project admins can manage this project" }] });
      });
      expect(db.atJob.update).not.toHaveBeenCalled();
      expect(runner.runAtJobNow).not.toHaveBeenCalled();
    },
  );

  it("requires project management after locking even if preflight saw an admin", async () => {
    const ownerUuid = "at-job-owner";
    let role = "admin";
    db.agent.findFirst.mockResolvedValue({ ownerUuid });
    db.projectMember.findUnique.mockImplementation(async () => ({ role }));
    db.projectMember.findFirst.mockResolvedValue({ userUuid: "another-admin" });
    vi.mocked(lockProjectAccess).mockImplementation(async () => { role = "editor"; });

    await withClient({ ...admin(), ownerUuid }, async (client) => {
      expect(await callTool(client, "chorus_admin_pause_at_job", { atJobUuid: privateAtJobUuid }))
        .toMatchObject({ isError: true, content: [{ type: "text", text: "Only project admins can manage this project" }] });
    });
    expect(lockProjectAccess).toHaveBeenCalledExactlyOnceWith(db, companyUuid, privateProjectUuid);
    expect(db.atJob.update).not.toHaveBeenCalled();
  });

  it.each(["chorus_admin_run_at_job_now", "chorus_get_at_job", "chorus_admin_delete_at_job"])(
    "returns the same error for hidden, other-company and missing at jobs on %s",
    async (name) => {
      await withClient(admin(), async (client) => {
        const hidden = await callTool(client, name, { atJobUuid: privateAtJobUuid });
        const foreign = await callTool(client, name, { atJobUuid: otherAtJobUuid });
        const absent = await callTool(client, name, { atJobUuid: missingAtJobUuid });
        expect(hidden).toEqual(absent);
        expect(foreign).toEqual(absent);
        expect(hidden).toMatchObject({ isError: true, content: [{ type: "text", text: "At job not found" }] });
      });
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(runner.runAtJobNow).not.toHaveBeenCalled();
    },
  );

  it("rejects creating an at job in a project the agent cannot see", async () => {
    await withClient(admin(), async (client) => {
      expect(await callTool(client, "chorus_admin_create_at_job", { ...input, projectUuid: otherProjectUuid }))
        .toMatchObject({ isError: true, content: [{ type: "text", text: "Project not found" }] });
    });
    expect(db.atJob.create).not.toHaveBeenCalled();
  });
});
