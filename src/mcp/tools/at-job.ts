import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import * as atJobService from "@/services/at-job.service";
import { runAtJobNow } from "@/services/at-job-runner.service";
import {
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
const atJobIdentitySchema = z.object({
  atJobUuid: z.string().uuid().describe("At job UUID"),
});
// Run time is text; the server resolves it with resolveAtTime. Clients never send an instant.
const atTimeFields = z.object({
  when: z.string().optional().describe('Relative or natural phrase, e.g. "tomorrow 9am" or "in 2 hours". Give exactly one of when and local.'),
  local: z.string().optional().describe("ISO date-time, e.g. 2026-12-18T09:00. Wall clock in timezone unless it ends in Z or an offset."),
  timezone: z.string().describe("IANA time zone, e.g. America/Phoenix"),
});
const atJobFields = atTimeFields.extend({
  name: z.string().describe("At job name"),
  assigneeUuid: z.string().uuid().describe("Agent UUID with task:write and project editor access"),
  enabled: z.boolean().optional().describe("False creates the job paused (defaults to true on create)"),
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
  "uuid", "projectUuid", "name", "runAt", "timezone", "assigneeUuid", "enabled", "state", "lastError",
] as const;

const atJobPageSize = 20;
const summaryTextLimit = 128;

function summarizeAtJob(atJob: Awaited<ReturnType<typeof atJobService.getAtJob>>) {
  return compactCollectionRow({
    ...atJob,
    name: truncateCodePoints(atJob.name, summaryTextLimit),
    timezone: truncateCodePoints(atJob.timezone, summaryTextLimit),
    lastError: atJob.lastError && truncateCodePoints(atJob.lastError, summaryTextLimit),
  }, summaryFields);
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

export function registerAtJobTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  const { companyUuid, actorUuid } = auth;
  const actor: atJobService.AtJobActor = { type: "agent", uuid: actorUuid };
  const managingActor = { ...actor, requireManagement: true };

  registerPermissionedTool(server, auth, "project:admin", "chorus_preview_at_time", {
    description: "Resolve a one-time run time (phrase or ISO date-time in a time zone) without saving. Returns the instant, wall clock, and any DST adjustment. Use before creating or retiming an at job.",
    // Strict like REST: an unknown key such as a client-computed runAt is rejected, not stripped.
    inputSchema: atTimeFields.strict(),
  }, async (input) => jsonResult(atJobService.resolveAtJobTime(companyUuid, actor, input)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_create_at_job", {
    description: "Create a one-time at job that creates a task from the template once at the resolved run time, then deletes itself. Rejects a past time.",
    inputSchema: atJobFields.extend({ projectUuid: projectUuidSchema }).strict(),
  }, async (input) => jsonResult(await atJobService.createAtJob(companyUuid, managingActor, input)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_update_at_job", {
    description: "Update supplied fields on an at job. A new when or local re-resolves the run time and re-arms a missed job; changing timezone requires a new run time. A supplied template replaces the existing one.",
    inputSchema: atJobFields.partial().extend(atJobIdentitySchema.shape).strict(),
  }, async ({ atJobUuid, ...updates }) =>
    jsonResult(await atJobService.updateAtJob(companyUuid, managingActor, atJobUuid, updates)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_delete_at_job", {
    description: "Cancel a pending or paused at job, or dismiss a missed one.",
    inputSchema: atJobIdentitySchema,
  }, async ({ atJobUuid }) => jsonResult(await atJobService.deleteAtJob(companyUuid, managingActor, atJobUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_pause_at_job", {
    description: "Pause a pending at job so it does not run at its time. A missed job cannot be paused.",
    inputSchema: atJobIdentitySchema,
  }, async ({ atJobUuid }) => jsonResult(await atJobService.pauseAtJob(companyUuid, managingActor, atJobUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_resume_at_job", {
    description: "Resume a paused at job. If its time passed while paused it is marked missed on the next tick.",
    inputSchema: atJobIdentitySchema,
  }, async ({ atJobUuid }) => jsonResult(await atJobService.resumeAtJob(companyUuid, managingActor, atJobUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_admin_run_at_job_now", {
    description: "Run an at job immediately (run late for a missed job). On success the task is created and the job deleted; on failure the job is kept with lastError.",
    inputSchema: atJobIdentitySchema,
  }, async ({ atJobUuid }) => jsonResult(await runAtJobNow(companyUuid, managingActor, atJobUuid)));

  registerPermissionedTool(server, auth, "project:admin", "chorus_list_at_jobs", collectionToolConfig({
    description: "List compact at job summaries in accessible projects, soonest first, optionally filtered by project and state. Use chorus_get_at_job for details.",
    inputSchema: z.object({
      projectUuid: projectUuidSchema.optional(),
      state: z.enum(["pending", "paused", "missed"]).optional().describe("pending = enabled and waiting, paused = disabled, missed = overdue and not run"),
      page: collectionPageSchema,
      pageSize: z.number().int().positive().max(atJobPageSize).default(atJobPageSize),
    }),
  }), async ({ projectUuid, state, page, pageSize }) => {
    const { atJobs, total } = await atJobService.listAtJobPage(companyUuid, actor, {
      projectUuid, state, skip: (page - 1) * pageSize, take: pageSize,
    });
    return {
      content: [{
        type: "text" as const,
        text: serializeBoundedCollection({ collectionKey: "atJobs", rows: atJobs.map(summarizeAtJob), total, page, pageSize }),
      }],
    };
  });

  registerPermissionedTool(server, auth, "project:admin", "chorus_get_at_job", {
    description: "Get an at job, including its task template.",
    inputSchema: atJobIdentitySchema,
  }, async ({ atJobUuid }) => jsonResult(await atJobService.getAtJob(companyUuid, actor, atJobUuid)));
}
