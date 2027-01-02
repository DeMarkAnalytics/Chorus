// src/mcp/tools/developer.ts
// Developer Agent MCP Tools (ARCHITECTURE.md §5.2)
// UUID-Based Architecture: All operations use UUIDs

import { taskReopenMessage } from "@/services/task-completion";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import * as taskService from "@/services/task.service";
import { claimedTaskAnswer } from "@/mcp/tools/claimed-task-answer";
import * as activityService from "@/services/activity.service";
import * as commentService from "@/services/comment.service";
import * as sessionService from "@/services/session.service";
import { ApiError } from "@/lib/api-handler";
import { AlreadyClaimedError, NotClaimedError } from "@/lib/errors";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { isAssignmentOwnedByActor } from "@/lib/uuid-resolver";
import { zArray } from "./schema-utils";
import { MAX_CRITERIA_PER_WRITE, MAX_CRITERION_EVIDENCE_LENGTH } from "@/lib/acceptance-criteria";
import { watchNote, withWatch } from "@/services/pull-request-watch.service";
import { recordBranch, recordBranchSchema, removeBranchRecord } from "@/services/idea-branches/record.service";
import { registerPermissionedTool } from "./register-helpers";
import { enforceToolClassification } from "./collection-contract";

export function registerDeveloperTools(server: McpServer, auth: AgentAuthContext) {
  server = enforceToolClassification(server);
  // chorus_claim_task - Claim a Task
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_claim_task",
    {
      description: "Claim a Task (open -> assigned). An assigned task that is already yours stays as it is. If the task was assigned to someone else, that owner's open question rounds and approval requests on it become yours.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ taskUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      try {
        const { changed } = await taskService.claimOwnTask({
          taskUuid: task.uuid,
          companyUuid: auth.companyUuid,
          agentUuid: auth.actorUuid,
        });

        // A task that was already the agent's own stayed as it is, so there is no assignment to record.
        if (changed) {
          await activityService.createActivity({
            companyUuid: auth.companyUuid,
            projectUuid: task.projectUuid,
            targetType: "task",
            targetUuid: task.uuid,
            actorType: "agent",
            actorUuid: auth.actorUuid,
            action: "assigned",
            value: { assigneeType: "agent", assigneeUuid: auth.actorUuid },
          });
        }

        // Fetch full task details with dependencies
        const fullTask = await taskService.getTask(auth.companyUuid, task.uuid, auth);

        const compact = claimedTaskAnswer(fullTask, { proceed: "you can proceed", finish: "After you finish" });

        return {
          content: [{ type: "text", text: JSON.stringify(compact, null, 2) }],
        };
      } catch (e) {
        if (e instanceof AlreadyClaimedError) {
          return { content: [{ type: "text", text: "Can only claim tasks with open or assigned status" }], isError: true };
        }
        throw e;
      }
    }
  );

  // chorus_release_task - Release a claimed Task
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_release_task",
    {
      description: "Release a claimed Task (assigned -> open). The assignee's open question rounds and approval requests on it are withdrawn.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ taskUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      // Check if the caller is the assignee. The shared helper also passes an
      // `agent_instance` assignment owned by this agent (instance uuid resolved
      // back to the owning agent first).
      const isAssignee = await isAssignmentOwnedByActor(auth, task.assigneeType, task.assigneeUuid);

      if (!isAssignee) {
        return { content: [{ type: "text", text: "Only the assignee can release a task" }], isError: true };
      }

      try {
        const updated = await taskService.releaseTask(task, { actorType: "agent", actorUuid: auth.actorUuid });

        return {
          content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }, null, 2) }],
        };
      } catch (e) {
        if (e instanceof NotClaimedError) {
          return { content: [{ type: "text", text: "Can only release tasks with assigned status" }], isError: true };
        }
        if (e instanceof ApiError) {
          return { content: [{ type: "text", text: e.message }], isError: true };
        }
        throw e;
      }
    }
  );

  // chorus_update_task — migrated to public.ts (available to all roles, enhanced with field editing)

  // chorus_submit_for_verify - Submit task for human verification
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_submit_for_verify",
    {
      description: "Submit task for human verification (in_progress -> to_verify)",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        summary: z.string().optional().describe("Work summary"),
      }),
    },
    async ({ taskUuid, summary }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      // Check if the caller is the assignee. The shared helper also passes an
      // `agent_instance` assignment owned by this agent.
      const isAssignee = await isAssignmentOwnedByActor(auth, task.assigneeType, task.assigneeUuid);

      if (!isAssignee) {
        return { content: [{ type: "text", text: "Only the assignee can submit for verification" }], isError: true };
      }

      if (task.status !== "in_progress") {
        return { content: [{ type: "text", text: "Can only submit for verification from in_progress status" }], isError: true };
      }

      const updated = await taskService.updateTask(
        task.uuid,
        { status: "to_verify" },
        { actorType: auth.type, actorUuid: auth.actorUuid },
        task.status
      );

      // Log activity
      await activityService.createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: task.uuid,
        actorType: "agent",
        actorUuid: auth.actorUuid,
        action: "submitted",
        value: summary ? { summary } : undefined,
      });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }, null, 2) }],
      };
    }
  );

  // chorus_report_criteria_self_check - Report self-check results on acceptance criteria
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_report_criteria_self_check",
    {
      description: "Report self-check results on acceptance criteria for a task you're working on",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        criteria: zArray(z.object({
          uuid: z.string().describe("AcceptanceCriterion UUID"),
          devStatus: z.enum(["passed", "failed"]).describe("Self-check result"),
          devEvidence: z.string().max(MAX_CRITERION_EVIDENCE_LENGTH).optional().describe(`Optional evidence/notes in Markdown (at most ${MAX_CRITERION_EVIDENCE_LENGTH} characters)`),
        }), MAX_CRITERIA_PER_WRITE).describe("Criteria self-check results"),
      }),
    },
    async ({ taskUuid, criteria }) => {
      // Verify caller is the assignee
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) return { content: [{ type: "text", text: "Task not found" }], isError: true };
      const isAssignee = await isAssignmentOwnedByActor(auth, task.assigneeType, task.assigneeUuid);
      if (!isAssignee) return { content: [{ type: "text", text: "Only the assignee can self-check acceptance criteria" }], isError: true };

      const result = await taskService.reportCriteriaSelfCheck(
        auth.companyUuid,
        taskUuid,
        criteria,
        { type: auth.type, actorUuid: auth.actorUuid },
      );
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  // chorus_report_work - Report work progress or completion
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_report_work",
    {
      description: "Report work progress or completion",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        report: z.string().describe("Work report content"),
        status: z.enum(["in_progress", "to_verify"]).optional().describe("Optional: update status at the same time. `in_progress` requires all dependencies resolved. The report is saved even if the change is refused."),
        sessionUuid: z.string().optional().describe("Session UUID (for sub-agent identification)"),
      }),
    },
    async ({ taskUuid, report, status, sessionUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      // Check if the caller is the assignee. The shared helper also passes an
      // `agent_instance` assignment owned by this agent.
      const isAssignee = await isAssignmentOwnedByActor(auth, task.assigneeType, task.assigneeUuid);

      if (!isAssignee) {
        return { content: [{ type: "text", text: "Only the assignee can report work" }], isError: true };
      }

      // Resolve session info
      let sessionName: string | undefined;
      if (sessionUuid) {
        const session = await sessionService.getSession(auth.companyUuid, sessionUuid);
        if (session && session.agentUuid === auth.actorUuid) {
          sessionName = session.name;
          await sessionService.heartbeatSession(auth.companyUuid, sessionUuid);
        }
      }

      // An open question round, an unresolved dependency, or a task that moved meanwhile, refuses the status change, but the report is still recorded.
      let refused: ApiError | null = null;
      let updated: taskService.TaskResponse | undefined;
      if (status && taskService.isValidTaskStatusTransition(task.status, status)) {
        try {
          updated = await taskService.updateTask(
            task.uuid,
            { status },
            { actorType: auth.type, actorUuid: auth.actorUuid, auth },
            task.status
          );
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          refused = error;
        }
      }

      // Write comment
      await commentService.createComment({
        companyUuid: auth.companyUuid,
        targetType: "task",
        targetUuid: task.uuid,
        content: report,
        authorType: "agent",
        authorUuid: auth.actorUuid,
        auth,
      });

      // Log activity
      await activityService.createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: task.uuid,
        actorType: "agent",
        actorUuid: auth.actorUuid,
        action: "comment_added",
        // Only a status the task really has: this record counts as proof that work on it started.
        value: { report, statusUpdated: updated?.status ?? (!refused && status === task.status ? status : null) },
        sessionUuid,
        sessionName,
      });

      if (refused) {
        const error = {
          code: refused.code, message: refused.message,
          ...(refused instanceof OpenQuestionRoundError && { roundUuid: refused.roundUuid }),
          ...(refused instanceof TaskSetWaitingError && refused.refusal),
          ...(refused instanceof TaskStartBlockedError && { blockers: refused.blockers, ...(refused.block && { block: refused.block }) }),
        };
        return {
          content: [{ type: "text", text: JSON.stringify({ error, reportSaved: true }) }],
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: `Work report recorded: ${report}${updated?.needsAssignee ? `\n${taskReopenMessage(updated.openItemsPreserved)}` : ""}` }],
      };
    }
  );

  const refusal = (error: unknown) => {
    if (!(error instanceof ApiError)) throw error;
    return { content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }], isError: true };
  };

  // chorus_record_branch - Record the branch and pull request of a Task or Idea
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_record_branch",
    {
      description: "Record the branch you work on, and its pull request once you open one, so that people see them on the Idea and the Task. Call it when you create the branch, when you open the pull request, and when its status changes. Recording the same branch or pull request again updates its record. The answer says in `watch` whether Chorus watches the pull request and whom it wakes when something changes, or why it doesn't, and in `next` what to do. Give either `taskUuid` (the record is stored on the Task's Idea and linked to the Task) or `ideaUuid`.",
      inputSchema: recordBranchSchema.extend({
        taskUuid: z.string().optional().describe("Task UUID. Give this or `ideaUuid`"),
        ideaUuid: z.string().optional().describe("Idea UUID, for a branch without a Task"),
      }).refine(({ taskUuid, ideaUuid }) => !taskUuid !== !ideaUuid, "Give either taskUuid or ideaUuid"),
    },
    async ({ taskUuid, ideaUuid, ...input }) => {
      try {
        const [record] = await withWatch([await recordBranch(auth, { taskUuid, ideaUuid }, input, { waitForFirstRead: true })]);
        const { watch = { active: false, reason: "no_pull_request" as const, wakes: [] }, ...pullRequest } = record.pullRequest ?? {};
        const answer = { ...record, pullRequest: record.pullRequest && pullRequest, watch, next: watchNote(watch) };
        return { content: [{ type: "text", text: JSON.stringify(answer, null, 2) }] };
      } catch (error) {
        return refusal(error);
      }
    }
  );

  // chorus_remove_branch_record - Remove a wrong branch record
  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_remove_branch_record",
    {
      description: "Remove a wrong branch or pull request record from an Idea. This changes only the record, never the branch or the pull request itself.",
      inputSchema: z.object({
        ideaUuid: z.string().describe("Idea UUID"),
        branchUuid: z.string().describe("Record UUID, from `repositories[].branches[]` of chorus_get_idea or `branches[]` of chorus_get_task"),
      }),
    },
    async ({ ideaUuid, branchUuid }) => {
      try {
        await removeBranchRecord(auth, ideaUuid, branchUuid);
        return { content: [{ type: "text", text: JSON.stringify({ removed: branchUuid }) }] };
      } catch (error) {
        return refusal(error);
      }
    }
  );
}
