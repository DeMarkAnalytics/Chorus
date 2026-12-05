import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import * as scheduleService from "@/services/schedule.service";
import { runNow } from "@/services/schedule-runner.service";
import {
  COLLECTION_TOOL_INVENTORY,
  collectionPageSchema,
  collectionPageSizeSchema,
  collectionToolConfig,
  compactCollectionRow,
  enforceToolClassification,
  serializeBoundedCollection,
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
  "uuid", "projectUuid", "name", "cron", "timezone", "assigneeUuid", "enabled",
  "nextRunAt", "lastRunAt", "lastRunOutcome", "lastTaskUuid",
] as const;

const recentRunLimit = COLLECTION_TOOL_INVENTORY.chorus_get_schedule.maximumRows;

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function jsonResult(value: unknown) {
  return textResult(JSON.stringify(value, null, 2));
}

export function registerScheduleTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  const { companyUuid, actorUuid } = auth;
  const actor: scheduleService.ScheduleActor = { type: "agent", uuid: actorUuid };

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_create_schedule", {
    description: "Create a recurring task schedule in a project.",
    inputSchema: scheduleFields.extend({ projectUuid: projectUuidSchema }),
  }, async (input) => jsonResult(await scheduleService.createSchedule(companyUuid, actor, input)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_update_schedule", {
    description: "Update supplied fields on a recurring task schedule. A supplied template replaces the existing template.",
    inputSchema: scheduleFields.partial().extend(scheduleIdentitySchema.shape),
  }, async ({ scheduleUuid, ...updates }) =>
    jsonResult(await scheduleService.updateSchedule(companyUuid, actor, scheduleUuid, updates)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_delete_schedule", {
    description: "Delete a recurring task schedule and its run history. Tasks that it created remain.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(await scheduleService.deleteSchedule(companyUuid, actor, scheduleUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_pause_schedule", {
    description: "Pause automatic runs for a recurring task schedule.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(await scheduleService.pauseSchedule(companyUuid, actor, scheduleUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_resume_schedule", {
    description: "Resume a recurring task schedule at its next future tick.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(await scheduleService.resumeSchedule(companyUuid, actor, scheduleUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_run_schedule_now", {
    description: "Run a schedule immediately under the overlap rule and keep its automatic cadence.",
    inputSchema: scheduleIdentitySchema,
  }, async ({ scheduleUuid }) => jsonResult(await runNow(companyUuid, actor, scheduleUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_list_schedules", collectionToolConfig({
    description: "List compact schedule summaries in accessible projects, optionally filtered by project. Use chorus_get_schedule for details.",
    inputSchema: z.object({
      projectUuid: projectUuidSchema.optional(),
      page: collectionPageSchema,
      pageSize: collectionPageSizeSchema,
    }),
  }), async ({ projectUuid, page, pageSize }) => {
    const schedules = await scheduleService.listSchedules(companyUuid, actor, { projectUuid });
    const skip = (page - 1) * pageSize;
    return textResult(serializeBoundedCollection({
      collectionKey: "schedules",
      rows: schedules.slice(skip, skip + pageSize).map((schedule) => compactCollectionRow(schedule, summaryFields)),
      total: schedules.length,
      page,
      pageSize,
    }));
  });

  registerPermissionedTool(server, auth, "project:admin", "chorus_get_schedule", collectionToolConfig({
    description: `Get a recurring task schedule and up to ${recentRunLimit} of its most recent runs.`,
    inputSchema: scheduleIdentitySchema,
  }), async ({ scheduleUuid }) => {
    const schedule = await scheduleService.getSchedule(companyUuid, actor, scheduleUuid);
    const runs = await scheduleService.listRuns(companyUuid, actor, scheduleUuid);
    return textResult(serializeBoundedCollection({
      collectionKey: "runs",
      rows: runs.slice(0, recentRunLimit),
      total: runs.length,
      page: 1,
      pageSize: recentRunLimit,
      extra: { schedule },
    }));
  });
}
