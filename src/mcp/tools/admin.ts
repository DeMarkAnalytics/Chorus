// src/mcp/tools/admin.ts
// Admin Agent exclusive MCP tools (ARCHITECTURE.md S5.2)
// Admin Agent acts on behalf of humans for approvals, verification, and project management
// UUID-Based Architecture: All operations use UUIDs

import { taskReopenMessage } from "@/services/task-completion";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import * as projectService from "@/services/project.service";
import * as proposalService from "@/services/proposal.service";
import * as taskService from "@/services/task.service";
import * as ideaService from "@/services/idea.service";
import * as documentService from "@/services/document.service";
import * as activityService from "@/services/activity.service";
import * as projectGroupService from "@/services/project-group.service";
import * as groupMemberService from "@/services/project-group-member.service";
import { DesignGateError, readableRefusal } from "@/services/design-plugins/design-gate.service";
import { DesignChangedError, shownDesignsSchema } from "@/services/design-plugins/design-check.service";
import { TaskSetCheckError } from "@/services/task-set-drafts";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { acceptJsonList, zArray } from "./schema-utils";
import { MAX_CRITERIA_PER_WRITE, MAX_CRITERION_EVIDENCE_LENGTH } from "@/lib/acceptance-criteria";
import { registerPermissionedTool, setRefusal } from "./register-helpers";
import { enforceToolClassification } from "./collection-contract";
import { MAX_HANDOFF_REASON_LENGTH, releaseInProgressTask } from "@/services/task-handoff.service";
import { ApiError } from "@/lib/api-handler";

export function registerAdminTools(server: McpServer, auth: AgentAuthContext) {
  server = enforceToolClassification(server);
  // chorus_admin_create_project - Create a new project
  registerPermissionedTool(
    server,
    auth,
    "project:write",
    "chorus_admin_create_project",
    {
      description: "Create a new project (Admin exclusive, acts on behalf of humans). To assign to a project group, first call chorus_get_project_groups to list available groups, then pass the groupUuid.",
      inputSchema: z.object({
        name: z.string().describe("Project name"),
        description: z.string().optional().describe("Project description"),
        groupUuid: z.string().optional().describe("Optional project group UUID to assign this project to. Use chorus_get_project_groups to list available groups."),
        visibility: z.enum(["public", "private"]).optional().describe("Project visibility (defaults to the group's visibility, or public when ungrouped). Private projects require an owner; your owner becomes the project admin."),
      }),
    },
    async ({ name, description, groupUuid, visibility }) => {
      if (visibility === "private" && !auth.ownerUuid) {
        return { content: [{ type: "text", text: "An agent without an owner cannot create a private project" }], isError: true };
      }
      const project = await projectService.createProject({
        companyUuid: auth.companyUuid,
        name,
        description: description || null,
        groupUuid: groupUuid || null,
        visibility,
        auth,
        createdByUuid: auth.ownerUuid ?? null,
        actor: { type: "agent", uuid: auth.actorUuid },
      });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: project.uuid, name: project.name, groupUuid: project.groupUuid }) }],
      };
    }
  );

  // chorus_admin_create_idea moved to pm.ts as chorus_pm_create_idea

  // chorus_admin_approve_proposal - Approve a Proposal
  registerPermissionedTool(
    server,
    auth,
    "proposal:admin",
    "chorus_admin_approve_proposal",
    {
      description: "Approve a Proposal (Admin exclusive, acts on behalf of humans). On approval, documentDrafts and taskDrafts in the Proposal are automatically materialized into real Document and Task entities -- no need to manually call create_document/create_tasks. In a project that requires a design, refused with DESIGN_CHECK_FAILED while the design check returns an error. A proposal with sets is refused with TASK_SET_CHECK_FAILED while the check of its sets returns one. " +
        "Refused with DESIGN_CHANGED when a linked design does not look as it did at submission: error.details.designs lists every design with its result (changed, added, removed, missing, no_submitted_picture need a confirmation; same and unchecked do not) and its current picture. Look at the pictures (imageUrl), then call again with confirmedDesigns. The approved pictures are the ones you name.",
      inputSchema: z.object({
        proposalUuid: z.string().describe("Proposal UUID"),
        reviewNote: z.string().optional().describe("Review note"),
        confirmedDesigns: acceptJsonList(shownDesignsSchema.shape.seen).optional().describe(
          "After a DESIGN_CHANGED refusal: one entry for every design of error.details.designs that needs a confirmation, copied from there: " +
          "linkUuid, its result, and snapshotUuid = current.snapshotUuid (null for a removed design and for one without a current picture). " +
          "Designs with the result same or unchecked may be left out. Needs design:read: without it the refusal has no snapshot IDs, and a person has to approve. " +
          "Refused again when a design changed once more after the refusal.",
        ),
      }),
    },
    async ({ proposalUuid, reviewNote, confirmedDesigns }) => {
      const proposal = await proposalService.getProposalByUuid(auth.companyUuid, proposalUuid);
      if (!proposal) {
        return { content: [{ type: "text", text: "Proposal not found" }], isError: true };
      }

      if (proposal.status !== "pending") {
        return { content: [{ type: "text", text: `Can only approve pending Proposals, current status: ${proposal.status}` }], isError: true };
      }

      let updated: proposalService.ApprovalResult;
      try {
        updated = await proposalService.approveProposal(
          proposalUuid,
          auth.companyUuid,
          auth.actorUuid,  // Admin Agent as reviewer
          reviewNote || null,
          "agent",
          auth,
          // Only when given: a caller without the list approves as before.
          ...(confirmedDesigns ? [{ seen: confirmedDesigns, confirmed: true }] : []),
        );
      } catch (caught) {
        const error = caught instanceof DesignGateError ? await readableRefusal(auth, proposalUuid, caught) : caught;
        if (error instanceof DesignChangedError) {
          const { code, message, check } = error;
          return { content: [{ type: "text", text: JSON.stringify({ error: { code, message, details: check } }) }], isError: true };
        }
        if (!(error instanceof DesignGateError || error instanceof TaskSetCheckError)) throw error;
        const { code, message, issues } = error;
        return { content: [{ type: "text", text: JSON.stringify({ error: { code, message, issues } }) }], isError: true };
      }

      const result: Record<string, unknown> = { uuid: updated.uuid, status: updated.status };
      if (updated.materializedTasks) result.materializedTasks = updated.materializedTasks;
      if (updated.materializedDocuments) result.materializedDocuments = updated.materializedDocuments;
      if (updated.reviewWarning) result.reviewWarning = updated.reviewWarning;
      if (updated.designCheck) result.designCheck = updated.designCheck;

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  // chorus_admin_close_proposal - Close a Proposal (terminal state)
  registerPermissionedTool(
    server,
    auth,
    "proposal:admin",
    "chorus_admin_close_proposal",
    {
      description: "Close a Proposal (Admin exclusive, permanently closes the proposal). After closing, the Proposal enters the closed terminal state and cannot be edited.",
      inputSchema: z.object({
        proposalUuid: z.string().describe("Proposal UUID"),
        reviewNote: z.string().describe("Reason for closing (required)"),
      }),
    },
    async ({ proposalUuid, reviewNote }) => {
      const proposal = await proposalService.getProposalByUuid(auth.companyUuid, proposalUuid);
      if (!proposal) {
        return { content: [{ type: "text", text: "Proposal not found" }], isError: true };
      }

      if (proposal.status !== "pending") {
        return { content: [{ type: "text", text: `Can only close pending Proposals, current status: ${proposal.status}` }], isError: true };
      }

      const updated = await proposalService.closeProposal(proposalUuid, auth.actorUuid, reviewNote, auth, true);

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }) }],
      };
    }
  );

  // chorus_admin_verify_task - Verify a Task (to_verify -> done)
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_admin_verify_task",
    {
      description: "Verify a Task (to_verify -> done, Admin exclusive, acts on behalf of humans). A design task (isDesign) is refused until its proposal is approved.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ taskUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      if (task.status !== "to_verify") {
        return { content: [{ type: "text", text: `Can only verify Tasks in to_verify status, current status: ${task.status}` }], isError: true };
      }

      let updated: taskService.TaskResponse;
      try {
        updated = await taskService.updateTask(
          task.uuid,
          { status: "done" },
          { actorType: auth.type, actorUuid: auth.actorUuid, auth },
          task.status,
        );
      } catch (error) {
        if (!(error instanceof UnmetCriteriaError)) throw error;
        return { content: [{ type: "text", text: `Cannot verify task: ${error.message}` }], isError: true };
      }

      const { uuid, status, reviewWarning } = updated;
      return {
        content: [{ type: "text", text: JSON.stringify({ uuid, status, reviewWarning }) }],
      };
    }
  );

  // chorus_admin_reopen_task - Reopen a task from to_verify
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_admin_reopen_task",
    {
      description: "Reopen a task from to_verify after verification fails. An assigned task with a deleted owner returns to open with needsAssignee=true. Otherwise it returns to in_progress, with force=true available to bypass unresolved dependencies.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        force: z.boolean().optional().describe("Force status change, bypassing dependency check"),
      }),
    },
    async ({ taskUuid, force }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      if (task.status !== "to_verify") {
        return { content: [{ type: "text", text: `Can only reopen Tasks in to_verify status, current status: ${task.status}` }], isError: true };
      }

      let updated: taskService.TaskResponse;
      try {
        const start = force === true ? taskService.forceUpdateTask : taskService.updateTask;
        updated = await start(task.uuid, { status: "in_progress" }, { actorType: auth.type, actorUuid: auth.actorUuid, auth }, task.status);
      } catch (error) {
        if (!(error instanceof TaskStartBlockedError)) throw error;
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "blocked_by_dependencies",
              message: `Task is blocked by ${error.blockers.length} unresolved dependency(ies). Use force=true to bypass.`,
              blockers: error.blockers,
            }),
          }],
          isError: true,
        };
      }

      await activityService.createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: task.uuid,
        actorType: "agent",
        actorUuid: auth.actorUuid,
        action: "reopened",
        ...(updated.needsAssignee && { value: { needsAssignee: true } }),
      });

      if (updated.needsAssignee) {
        return {
          content: [{ type: "text", text: JSON.stringify({
            uuid: updated.uuid, status: updated.status, needsAssignee: true, message: taskReopenMessage(updated.openItemsPreserved),
            ...(updated.openItemsPreserved && { openItemsPreserved: true }),
          }) }],
        };
      }

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }) }],
      };
    }
  );

  // chorus_admin_release_task - Put an in-progress task back to open. chorus_release_task stays the
  // assignee's own tool for an assigned task.
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_admin_release_task",
    {
      description: "Release an in-progress task: it goes back to open with no owner, and keeps its comments, acceptance criteria, references and dependencies. Your reason is posted as a comment that wakes nobody. The previous owner is checked out and notified, and its open question rounds and approval requests on the task are withdrawn. In-progress tasks only (else TASK_NOT_IN_PROGRESS); to give the task to another agent in one step, use chorus_pm_handoff_task.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID (the task must be in_progress)"),
        reason: z.string().describe(`Why the task is released (1 to ${MAX_HANDOFF_REASON_LENGTH} characters). It is shown on the task and in its activity.`),
      }),
    },
    async ({ taskUuid, reason }) => {
      try {
        const updated = await releaseInProgressTask({
          companyUuid: auth.companyUuid,
          taskUuid,
          reason,
          actor: { type: "agent", uuid: auth.actorUuid },
          auth,
        });
        return {
          content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }) }],
        };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return { content: [{ type: "text", text: `${error.code}: ${error.message}` }], isError: true };
      }
    }
  );

  // chorus_mark_acceptance_criteria - Mark acceptance criteria as passed or failed
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_mark_acceptance_criteria",
    {
      description: "Mark acceptance criteria as passed or failed (admin verification)",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        criteria: zArray(z.object({
          uuid: z.string().describe("AcceptanceCriterion UUID"),
          status: z.enum(["passed", "failed"]).describe("Verification result"),
          evidence: z.string().max(MAX_CRITERION_EVIDENCE_LENGTH).optional().describe(`Optional evidence/notes in Markdown (at most ${MAX_CRITERION_EVIDENCE_LENGTH} characters)`),
        }), MAX_CRITERIA_PER_WRITE).describe("Criteria verification results (batch)"),
      }),
    },
    async ({ taskUuid, criteria }) => {
      const result = await taskService.markAcceptanceCriteria(
        auth.companyUuid,
        taskUuid,
        criteria,
        { type: auth.type, actorUuid: auth.actorUuid },
      );
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  // chorus_admin_close_task - Close a Task (any -> closed)
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_admin_close_task",
    {
      description: "Close a Task (any status -> closed, Admin exclusive)",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ taskUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      if (task.status === "closed") {
        return { content: [{ type: "text", text: "Task is already in closed status" }], isError: true };
      }

      const updated = await taskService.updateTask(
        task.uuid,
        { status: "closed" },
        { actorType: auth.type, actorUuid: auth.actorUuid }
      );

      await activityService.createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: task.uuid,
        actorType: "agent",
        actorUuid: auth.actorUuid,
        action: "closed",
      });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: updated.uuid, status: updated.status }) }],
      };
    }
  );

  // chorus_admin_delete_idea - Delete an Idea
  registerPermissionedTool(
    server,
    auth,
    "idea:admin",
    "chorus_admin_delete_idea",
    {
      description: "Delete an Idea (Admin exclusive, can delete any Idea)",
      inputSchema: z.object({
        ideaUuid: z.string().describe("Idea UUID"),
      }),
    },
    async ({ ideaUuid }) => {
      const idea = await ideaService.getIdeaByUuid(auth.companyUuid, ideaUuid);
      if (!idea) {
        return { content: [{ type: "text", text: "Idea not found" }], isError: true };
      }

      await ideaService.deleteIdea(ideaUuid);

      return {
        content: [{ type: "text", text: `Idea ${ideaUuid} deleted` }],
      };
    }
  );

  // chorus_admin_delete_task - Delete a Task
  registerPermissionedTool(
    server,
    auth,
    "task:admin",
    "chorus_admin_delete_task",
    {
      description: "Delete a task. Refuses with TASK_SET_RECORD_IN_USE if deletion would drop a branch or pull request that a later unfinished set awaits.",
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
        await taskService.deleteTask(taskUuid, auth);
      } catch (error) {
        if (error instanceof ApiError && (error.code === "TASK_SET_RECORD_IN_USE" || error.code === "CONFLICT")) return setRefusal(error);
        throw error;
      }

      return {
        content: [{ type: "text", text: `Task ${taskUuid} deleted` }],
      };
    }
  );

  // chorus_admin_delete_document - Delete a Document
  registerPermissionedTool(
    server,
    auth,
    "document:admin",
    "chorus_admin_delete_document",
    {
      description: "Delete a Document (Admin exclusive, can delete any Document)",
      inputSchema: z.object({
        documentUuid: z.string().describe("Document UUID"),
      }),
    },
    async ({ documentUuid }) => {
      const doc = await documentService.getDocument(auth.companyUuid, documentUuid);
      if (!doc) {
        return { content: [{ type: "text", text: "Document not found" }], isError: true };
      }

      await documentService.deleteDocument(documentUuid);

      return {
        content: [{ type: "text", text: `Document ${documentUuid} deleted` }],
      };
    }
  );

  // ===== Project Group Admin Tools =====

  // chorus_admin_create_project_group - Create a new project group
  registerPermissionedTool(
    server,
    auth,
    "project:write",
    "chorus_admin_create_project_group",
    {
      description: "Create a public or private project group. Your owner becomes its Admin.",
      inputSchema: z.object({
        name: z.string().describe("Project group name"),
        description: z.string().optional().describe("Project group description"),
        visibility: z.enum(["public", "private"]).optional().describe("Group visibility (default public)"),
      }),
    },
    async ({ name, description, visibility }) => {
      const group = await projectGroupService.createProjectGroup({
        companyUuid: auth.companyUuid,
        name,
        description: description || null,
        visibility,
        auth,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(group, null, 2) }],
      };
    }
  );

  // chorus_admin_update_project_group - Update a project group
  registerPermissionedTool(
    server,
    auth,
    "project:write",
    "chorus_admin_update_project_group",
    {
      description: "Update group settings or manage one explicit member. Groups without an explicit Admin compute their company's first user as automatic Admin without storing a grant. Set preview=true with visibility to obtain an impact summary and confirmationToken, then confirm the same change. Access administration requires your owner's explicit or automatic group Admin role.",
      inputSchema: z.object({
        groupUuid: z.string().describe("Project Group UUID"),
        name: z.string().optional().describe("New group name"),
        description: z.string().optional().describe("New group description"),
        visibility: z.enum(["public", "private"]).optional(),
        preview: z.boolean().optional().describe("Return the access impact without changing the group"),
        confirmationToken: z.string().optional().describe("Current token from this actor's matching preview"),
        memberAction: z.enum(["add", "update", "remove"]).optional(),
        userUuid: z.string().optional().describe("Same-company user to grant, update or remove"),
        role: z.enum(["viewer", "editor", "admin"]).optional().describe("Explicit group member role"),
      }).strict(),
    },
    async ({ groupUuid, name, description, visibility, preview, confirmationToken, memberAction, userUuid, role }) => {
      if (memberAction) {
        if (!userUuid || (memberAction !== "remove" && !role) ||
            name !== undefined || description !== undefined || visibility !== undefined ||
            preview || confirmationToken !== undefined) {
          return { content: [{ type: "text", text: "Member changes require userUuid (and role for add/update) and must be submitted separately from group settings" }], isError: true };
        }
        const member = memberAction === "remove"
          ? await groupMemberService.removeGroupMember(auth, groupUuid, userUuid)
          : memberAction === "add"
            ? await groupMemberService.addGroupMember(auth, groupUuid, userUuid, role!)
            : await groupMemberService.updateGroupMember(auth, groupUuid, userUuid, role!);
        return { content: [{ type: "text", text: JSON.stringify(member, null, 2) }] };
      }
      if (userUuid !== undefined || role !== undefined) {
        return { content: [{ type: "text", text: "memberAction is required for member changes" }], isError: true };
      }
      if (preview) {
        if (!visibility || name !== undefined || description !== undefined) {
          return { content: [{ type: "text", text: "Preview requires visibility and must be separate from settings changes" }], isError: true };
        }
        const impact = await projectGroupService.getGroupVisibilityPreview(auth, groupUuid, visibility);
        return { content: [{ type: "text", text: JSON.stringify(impact, null, 2) }] };
      }
      const group = await projectGroupService.updateProjectGroup({
        companyUuid: auth.companyUuid,
        groupUuid,
        name,
        description,
        visibility,
        confirmationToken,
        auth,
      });

      if (!group) {
        return { content: [{ type: "text", text: "Project group not found" }], isError: true };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(group, null, 2) }],
      };
    }
  );

  // chorus_admin_delete_project_group - Delete a project group
  registerPermissionedTool(
    server,
    auth,
    "project:write",
    "chorus_admin_delete_project_group",
    {
      description: "Delete a project group as an explicit group Admin. Retained private projects preserve their effective grants. Set deleteProjects=true to delete its projects instead.",
      inputSchema: z.object({
        groupUuid: z.string().describe("Project Group UUID"),
        deleteProjects: z.boolean().optional(),
      }),
    },
    async ({ groupUuid, deleteProjects = false }) => {
      const deleted = await projectGroupService.deleteProjectGroup(auth.companyUuid, groupUuid, deleteProjects, auth);

      if (!deleted) {
        return { content: [{ type: "text", text: "Project group not found" }], isError: true };
      }

      return {
        content: [{ type: "text", text: `Project group ${groupUuid} deleted` }],
      };
    }
  );

  // chorus_admin_move_project_to_group - Move a project to a group or ungroup it
  registerPermissionedTool(
    server,
    auth,
    "project:write",
    "chorus_admin_move_project_to_group",
    {
      description: "Move a project or ungroup it (groupUuid=null). Set preview=true to obtain the access impact and confirmationToken; confirm that same target with the current token. Private boundaries and public role expansions require Admin authorization.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        groupUuid: z.string().nullable().describe("Target Project Group UUID (null to ungroup)"),
        preview: z.boolean().optional(),
        confirmationToken: z.string().optional(),
      }),
    },
    async ({ projectUuid, groupUuid, preview, confirmationToken }) => {
      if (preview) {
        const impact = await projectGroupService.getProjectGroupMovePreview(auth, projectUuid, groupUuid);
        return { content: [{ type: "text", text: JSON.stringify(impact, null, 2) }] };
      }
      const result = await projectGroupService.moveProjectToGroup(
        auth.companyUuid,
        projectUuid,
        groupUuid,
        auth,
        confirmationToken,
      );

      if (!result) {
        return { content: [{ type: "text", text: "Project or project group not found" }], isError: true };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
