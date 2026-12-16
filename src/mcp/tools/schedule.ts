import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import * as scheduleService from "@/services/schedule.service";
import { runNow } from "@/services/schedule-runner.service";
import {
  COLLECTION_TOOL_INVENTORY,
  CollectionPayloadTooLargeError,
  buildBoundedCollectionPayload,
  collectionPageSchema,
  collectionToolConfig,
  compactCollectionRow,
  enforceToolClassification,
  serializeBoundedCollection,
  truncateCodePoints,
} from "./collection-contract";
import { registerPermissionedTool } from "./register-helpers";
import { zArray } from "./schema-utils";

const projectUuidSchema = z.string().uuid().describe("Project UUID");
const scheduleIdentitySchema = z.object({
  scheduleUuid: z.string().uuid().describe("Schedule UUID"),
});
const scheduleFields = z.object({
  name: z.string().describe("Schedule name"),
  cron: z.string().describe("Five-field cron expression"),
  timezone: z.string().describe("IANA time zone, e.g. America/Phoenix"),
  assigneeUuid: z.string().uuid().describe("Agent UUID with task:write and project editor access"),
  enabled: z.boolean().optional().describe("Whether the schedule fires automatically (defaults to true on create)"),
  isDeploy: z.boolean().optional().describe("Mark this schedule and the tasks it creates as deployments"),
  template: z.object({
    title: z.string().describe("Task title, supports {{date}}, {{time}}, and {{datetime}}"),
    description: z.string().nullish(),
    priority: z.enum(["low", "medium", "high"]).optional(),
    storyPoints: z.number().nullish(),
    acceptanceCriteriaItems: zArray(z.object({
      description: z.string(),
      required: z.boolean().optional(),
    })),
  }),
});

const summaryFields = [
  "uuid", "projectUuid", "name", "cron", "timezone", "assigneeUuid", "enabled", "isDeploy",
  "nextRunAt", "lastRunAt", "lastRunOutcome", "lastTaskUuid",
] as const;

const schedulePageSize = 20;
const summaryTextLimit = 128;

function summarizeSchedule(schedule: Awaited<ReturnType<typeof scheduleService.getSchedule>>) {
  return compactCollectionRow({
    ...schedule,
    name: truncateCodePoints(schedule.name, summaryTextLimit),
    cron: truncateCodePoints(schedule.cron, summaryTextLimit),
    timezone: truncateCodePoints(schedule.timezone, summaryTextLimit),
  }, summaryFields);
}

const recentRunLimit = COLLECTION_TOOL_INVENTORY.chorus_get_schedule.maximumRows;

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function jsonResult(value: unknown) {
  return textResult(JSON.stringify(value, null, 2));
}

// Task project UUIDs are used by the REST dashboard to build links.
function omitTaskLinkProjects<T extends { lastTaskProjectUuid?: string | null; taskProjectUuid?: string | null }>(value: T) {
  const result = { ...value };
  delete result.lastTaskProjectUuid;
  delete result.taskProjectUuid;
  return result;
}

export function registerScheduleTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  const { companyUuid, actorUuid } = auth;
  const actor: scheduleService.ScheduleActor = { type: "agent", uuid: actorUuid };
  const managingActor = { ...actor, requireManagement: true };

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_create_schedule", {
    description: "Create a recurring task schedule in a project.",
    inputSchema: scheduleFields.extend({ projectUuid: projectUuidSchema }),
  }, async (input) => jsonResult(await scheduleService.createSchedule(companyUuid, managingActor, input)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_update_schedule", {
    description: "Update supplied fields on a recurring task schedule. A supplied template replaces the existing template.",
    inputSchema: scheduleFields.partial().extend(scheduleIdentitySchema.shape),
  }, async ({ scheduleUuid, ...updates }) =>
    jsonResult(omitTaskLinkProjects(await scheduleService.updateSchedule(companyUuid, managingActor, scheduleUuid, updates))));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_delete_schedule", {
    description: "Delete a recurring task schedule and its run history. Tasks that it created remain.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(omitTaskLinkProjects(await scheduleService.deleteSchedule(companyUuid, managingActor, scheduleUuid))));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_pause_schedule", {
    description: "Pause automatic runs for a recurring task schedule.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(omitTaskLinkProjects(await scheduleService.pauseSchedule(companyUuid, managingActor, scheduleUuid))));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_resume_schedule", {
    description: "Resume a recurring task schedule at its next future tick.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(omitTaskLinkProjects(await scheduleService.resumeSchedule(companyUuid, managingActor, scheduleUuid))));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_run_schedule_now", {
    description: "Run a schedule immediately under the overlap rule and keep its automatic cadence.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(omitTaskLinkProjects(await runNow(companyUuid, managingActor, scheduleUuid))));

  registerPermissionedTool(server, auth, "project:admin", "chorus_list_schedules", collectionToolConfig({
    description: "List compact schedule summaries in accessible projects, optionally filtered by project. Use chorus_get_schedule for details.",
    inputSchema: z.object({
      projectUuid: projectUuidSchema.optional(),
      page: collectionPageSchema,
      pageSize: z.number().int().positive().max(schedulePageSize).default(schedulePageSize),
    }),
  }), async ({ projectUuid, page, pageSize }) => {
    const { schedules, total } = await scheduleService.listSchedulePage(companyUuid, actor, {
      projectUuid, skip: (page - 1) * pageSize, take: pageSize,
    });
    return textResult(serializeBoundedCollection({
      collectionKey: "schedules",
      rows: schedules.map(summarizeSchedule),
      total,
      page,
      pageSize,
    }));
  });

  registerPermissionedTool(server, auth, "project:admin", "chorus_get_schedule", collectionToolConfig({
    description: `Get a recurring task schedule and up to ${recentRunLimit} recent runs. Set includeRuns to false for complete schedule details without a collection limit.`,
    inputSchema: scheduleIdentitySchema.extend({ includeRuns: z.boolean().default(true) }),
  }), async ({ scheduleUuid, includeRuns }) => {
    const schedule = omitTaskLinkProjects(await scheduleService.getSchedule(companyUuid, actor, scheduleUuid));
    if (!includeRuns) return jsonResult({ schedule });
    const runs = await scheduleService.listRuns(companyUuid, actor, scheduleUuid);
    const history = {
      collectionKey: "runs",
      rows: runs.slice(0, recentRunLimit).map(omitTaskLinkProjects),
      total: runs.length,
      page: 1,
      pageSize: recentRunLimit,
    };
    try {
      const detail = buildBoundedCollectionPayload({ ...history, extra: { schedule } });
      if (detail.returned === history.rows.length) return jsonResult(detail);
    } catch (error) {
      if (!(error instanceof CollectionPayloadTooLargeError)) throw error;
    }
    return textResult(serializeBoundedCollection({
      ...history,
      rows: history.rows.map((run) => ({
        ...run,
        error: run.error && truncateCodePoints(run.error, summaryTextLimit),
      })),
      extra: { schedule: summarizeSchedule(schedule), scheduleCompacted: true },
    }));
  });
}
