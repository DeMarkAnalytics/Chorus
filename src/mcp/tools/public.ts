import { serializeAgentQueue } from "./agent-queue-output";
import { rotateAgentKey } from "@/services/api-key-rotation.service";
import { capabilityReport, reportCapabilities } from "@/services/agent-capabilities.service";
// src/mcp/tools/public.ts
// Public MCP tools - available to all Agents (ARCHITECTURE.md §5.2)
// UUID-Based Architecture: All operations use UUIDs

import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { listTaskSets, moveTaskToSet } from "@/services/task-set-change.service";
import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { getIdeaTeamContext, recommendIdeaTeamRole, delegateIdeaTeamProduct } from "@/services/idea-team.service";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  collectionPageSchema,
  collectionPageSizeSchema,
  collectionToolConfig,
  compactCollectionRow,
  enforceToolClassification,
  serializeBoundedAggregate,
  serializeBoundedCollection,
  truncatePreviewText,
} from "./collection-contract";
import type { AgentAuthContext } from "@/types/auth";
import * as projectService from "@/services/project.service";
import { projectExists } from "@/services/project.service";
import { getProjectAccess } from "@/services/project-access.service";
import * as ideaService from "@/services/idea.service";
import * as documentService from "@/services/document.service";
import { clearTaskBlock, setTaskBlock, taskBlockInput } from "@/services/task-block.service";
import * as taskService from "@/services/task.service";
import { taskReopenMessage } from "@/services/task-completion";
import { isHiddenTaskLink } from "@/lib/task-links";
import { TASK_STORY_POINTS_HINT } from "@/lib/task-story-points";
import * as proposalService from "@/services/proposal.service";
import * as referenceArtifactService from "@/services/reference-artifact.service";
import { listIdeaBranches, listTaskBranches } from "@/services/idea-branches/view.service";
import { withWatch } from "@/services/pull-request-watch.service";
import { getReviewScope, listReviewGroups, pullRequestsMerged } from "@/services/pull-request-review.service";
import { getTaskDelivery } from "@/services/task-delivery.service";
import { prisma } from "@/lib/prisma";
import { REFERENCE_TYPES } from "@/services/reference-artifact.service";
import * as activityService from "@/services/activity.service";
import * as commentService from "@/services/comment.service";
import * as reviewRequestService from "@/services/review-request.service";
import * as assignmentService from "@/services/assignment.service";
import { answerItemSchema, questionItemSchema, zArray } from "./schema-utils";
import * as notificationService from "@/services/notification.service";
import * as elaborationService from "@/services/elaboration.service";
import * as questionRoundService from "@/services/question-round.service";
import * as approvalRequestService from "@/services/approval-request.service";
import { APPROVAL_LIMITS } from "@/types/approval-request";
import { QUESTION_TARGET_TYPES, type QuestionTargetType } from "@/types/question-round";
import * as projectGroupService from "@/services/project-group.service";
import { listGroupMembers } from "@/services/project-group-member.service";
import * as mentionService from "@/services/mention.service";
import * as searchService from "@/services/search.service";
import * as sessionService from "@/services/session.service";
import * as checkinService from "@/services/checkin.service";
import { getProjectAgentTeam } from "@/services/project-agent-team.service";
import { registerPermissionedTool, setRefusal } from "./register-helpers";
import { getProjectDesignSettings } from "@/services/design-plugins/project-design.service";
import { isAssignmentOwnedByActor } from "@/lib/uuid-resolver";
import { hasPmOrAdminPreset } from "@/lib/agent-dashboard-access";
import { getAgentPlanLimitsForCaller } from "@/services/plan-limit.service";
import { getAgentQueue } from "@/services/agent-queue.service";
import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import {
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
  MAX_CRITERIA_PER_CREATE,
  MAX_CRITERIA_PER_WRITE,
  MAX_CRITERION_DESCRIPTION_LENGTH,
  MAX_TASKS_PER_CREATE,
  hasNonEmptyAcceptanceCriteria,
} from "@/lib/acceptance-criteria";

export const PER_TASK_IDEA_UUID_ERROR =
  "ideaUuid is not supported inside tasks[]; set the top-level ideaUuid to link every task in the batch to the Idea (Quick Task mode, no proposalUuid)";

export function registerPublicTools(server: McpServer, auth: AgentAuthContext, presentedKeyUuid?: string) {
  server = enforceToolClassification(server);
  server.registerTool(
    "chorus_rotate_api_key",
    {
      description: "Replace the API key authenticating this request. The response contains the new key once. The previous key stops working at expiresOldKeyAt and cannot rotate again.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const result = presentedKeyUuid && await rotateAgentKey(auth.companyUuid, auth.actorUuid, presentedKeyUuid);
        if (result) {
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        }
        return { content: [{ type: "text", text: "This API key is no longer eligible for rotation" }], isError: true };
      } catch {
        logger.error({ agentUuid: auth.actorUuid }, "API key rotation failed");
        return { content: [{ type: "text", text: "API key rotation failed" }], isError: true };
      }
    },
  );
  if (hasPmOrAdminPreset(auth)) {
    server.registerTool(
      "chorus_get_agent_plan_limits",
      {
        description: "Latest 5-hour and weekly plan-limit readings, window thresholds and effective state for agents with your owner. Admin and PM agents only.",
        inputSchema: z.object({ agentUuid: z.string().uuid().optional() }),
      },
      async ({ agentUuid }) => {
        if (!hasPmOrAdminPreset(auth)) {
          return { content: [{ type: "text", text: "Forbidden" }], isError: true };
        }
        const result = await getAgentPlanLimitsForCaller({
          companyUuid: auth.companyUuid, ownerUuid: auth.ownerUuid, agentUuid,
        });
        if ("notFound" in result) {
          return { content: [{ type: "text", text: "Agent not found" }], isError: true };
        }
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      },
    );
  }

  const serializePage = (
    collectionKey: string,
    rows: unknown[],
    total: number,
    page: number,
    pageSize: number,
    keys: readonly string[],
    textKeys?: readonly string[],
    extra?: Record<string, unknown>,
  ) =>
    serializeBoundedCollection({
      collectionKey,
      rows: rows.map((row) => compactCollectionRow(row, keys, textKeys)),
      total,
      page,
      pageSize,
      extra,
    });

  const serializeAuthoritativePage = (
    collectionKey: string,
    rows: unknown[],
    total: number,
    page: number,
    pageSize: number,
    extra?: Record<string, unknown>,
  ) =>
    serializeBoundedCollection({
      collectionKey,
      rows,
      total,
      page,
      pageSize,
      extra,
    });

  const questionRoundSummary = async (targetType: QuestionTargetType, targetUuid: string) => {
    const state = await questionRoundService.hasOpenRound(targetType, targetUuid, auth.companyUuid);
    return { open: state.open, pendingRoundUuid: state.roundUuid ?? null };
  };

  const compactTracker = (
    tracker: Record<string, { name: string; ideas?: unknown[]; tasks?: unknown[] }>,
    itemKey: "ideas" | "tasks",
    keys: readonly string[],
    maximumRows = 100,
  ) => {
    let remaining = maximumRows;
    const compact: Record<string, { name: string; [key: string]: unknown }> = {};
    for (const [projectUuid, project] of Object.entries(tracker)) {
      const items = project[itemKey] ?? [];
      const rows = items
        .slice(0, remaining)
        .map((row) => compactCollectionRow(row, keys));
      remaining -= rows.length;
      compact[projectUuid] = {
        name: project.name,
        [itemKey]: rows,
      };
    }
    return compact;
  };

  // Inline reference item shape (Thread C) for the per-task references[] on
  // chorus_create_tasks. Enum derived from the service's allowed set so the
  // schema and service validation never drift; matches the createReferences
  // helper's ReferenceCreateItem ({ type, url, title, notes? }).
  const referenceInlineItemSchema = z.object({
    type: z.enum(REFERENCE_TYPES as unknown as [string, ...string[]]).describe("Reference type: docs, repo, issue_pr, or paper_blog"),
    url: z.string().describe("Web URL (http:// or https://)"),
    title: z.string().describe("Reference title"),
    notes: z.string().optional().describe("Optional one-line summary of why this reference is relevant — keep it to a single concise sentence (~200 chars, ≤2 lines); the UI clamps the display to 2 lines. Stored verbatim; no fetch."),
  });

  // chorus_get_project - Get project details and context
  server.registerTool(
    "chorus_get_project",
    {
      description: "Get project details and context",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
      }),
    },
    async ({ projectUuid }) => {
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }
      const { project: accessProject, level } = await getProjectAccess(auth, projectUuid);
      if (!accessProject || level === "none") {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }
      const design = await getProjectDesignSettings(auth.companyUuid, projectUuid);
      return {
        content: [{ type: "text", text: JSON.stringify({ ...project, visibility: accessProject.visibility, accessLevel: level, ...design }, null, 2) }],
      };
    }
  );

  registerPermissionedTool(server, auth, "project:read", "chorus_get_project_team", {
    description: "Read your owner's private Team for a project, including eligible caller roles, member eligibility, online/activeCount and handoff warnings. Returns team:null when unconfigured or ownerless. Does not grant permissions or assign work.",
    inputSchema: z.object({ projectUuid: z.string().uuid().describe("Project UUID") }),
    annotations: { readOnlyHint: true },
  }, async ({ projectUuid }) => ({
    content: [{ type: "text", text: JSON.stringify({ team: await getProjectAgentTeam(auth, projectUuid) }, null, 2) }],
  }));

  registerPermissionedTool(server, auth, "idea:read", "chorus_get_idea_team_context", {
    description: "Read an Idea's Team state: managed/paused/unmanaged, its orchestrator (the Idea's current assignee) and whether a human requested YOLO. The private routing roster (Team roles, product delegate) is returned only to the Team owner and the owner's agents. The Team only decides who does which work; approvals follow the normal workflow. Never claim an unassigned Idea because a Team exists.",
    inputSchema: z.object({ ideaUuid: z.string().uuid().describe("Idea UUID") }),
    annotations: { readOnlyHint: true },
  }, async ({ ideaUuid }) => ({
    content: [{ type: "text", text: JSON.stringify(await getIdeaTeamContext(auth, ideaUuid), null, 2) }],
  }));

  registerPermissionedTool(server, auth, "idea:read", "chorus_recommend_team_agent", {
    description: "Recommend a product, development or review agent for a Team-managed Idea from live eligibility, online status, load and affinity. Development ties use custom capability names in the task title and description and return matchedCapabilities. Review never recommends an author of the work or the caller, prefers the previous reviewer, and falls back to the orchestrator's sub-agent when no reviewer is available. To have Chorus pick and wake the reviewer in one call, use chorus_request_review without a reviewerUuid. Owner-private; does not assign or wake anyone. Follow recommended / lead_decision / manual / paused. Optional taskUuid or proposalUuid must belong to the Idea; supply at most one. Review without a target reviews the whole Idea.",
    inputSchema: z.object({
      ideaUuid: z.string().uuid().describe("Idea UUID"),
      role: z.enum(["product", "development", "review"]),
      taskUuid: z.string().uuid().optional().describe("Related Task UUID for development affinity or task review"),
      proposalUuid: z.string().uuid().optional().describe("Related Proposal UUID for proposal review"),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ ideaUuid, role, taskUuid, proposalUuid }) => ({
    content: [{ type: "text", text: JSON.stringify(await recommendIdeaTeamRole(auth, ideaUuid, role, taskUuid, proposalUuid), null, 2) }],
  }));

  registerPermissionedTool(server, auth, "idea:write", "chorus_delegate_team_product", {
    description: "The current assignee of an active Team-managed Idea delegates elaboration and proposal authoring to an eligible product agent of the owner's Team, and @mentions it. The assignee stays the Idea's sole owner. Grants no permissions; the delegate cannot resolve elaboration, approve proposals or verify tasks.",
    inputSchema: z.object({
      ideaUuid: z.string().uuid().describe("Idea UUID"),
      agentUuid: z.string().uuid().describe("Eligible product agent UUID"),
    }),
  }, async ({ ideaUuid, agentUuid }) => ({
    content: [{ type: "text", text: JSON.stringify(await delegateIdeaTeamProduct(auth, ideaUuid, agentUuid), null, 2) }],
  }));

  // chorus_list_projects - List all projects
  server.registerTool(
    "chorus_list_projects",
    collectionToolConfig({
      description: "List compact project summaries. Use chorus_get_project for full details.",
      inputSchema: z.object({
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ page, pageSize }) => {
      const skip = (page - 1) * pageSize;
      const { projects, total } = await projectService.listProjects({
        companyUuid: auth.companyUuid,
        auth,
        skip,
        take: pageSize,
      });
      return {
        content: [{
          type: "text",
          text: serializePage(
            "projects",
            projects,
            total,
            page,
            pageSize,
            ["uuid", "name", "status", "visibility", "groupUuid", "_count", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_ideas - Get Ideas list
  server.registerTool(
    "chorus_get_ideas",
    collectionToolConfig({
      description: "Get compact Idea summaries for a project. Use chorus_get_idea for full details.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        status: z.enum(["open", "elaborating", "elaborated"]).optional().describe("Filter by status"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, status, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const skip = (page - 1) * pageSize;
      const { ideas, total } = await ideaService.listIdeas({
        companyUuid: auth.companyUuid,
        projectUuid,
        skip,
        take: pageSize,
        status,
        viewer: auth,
      });

      return {
        content: [{
          type: "text",
          text: serializePage(
            "ideas",
            ideas,
            total,
            page,
            pageSize,
            ["uuid", "title", "status", "derivedStatus", "projectUuid", "parentUuid", "reportCount", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_documents - Get Documents list
  server.registerTool(
    "chorus_get_documents",
    collectionToolConfig({
      description: "Get compact Document summaries for a project. Use chorus_get_document for full content.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        type: z.enum(["prd", "tech_design", "adr", "spec", "guide", "report"]).optional().describe("Filter by type"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, type, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const skip = (page - 1) * pageSize;
      const { documents, total } = await documentService.listDocuments({
        companyUuid: auth.companyUuid,
        projectUuid,
        skip,
        take: pageSize,
        type,
      });

      return {
        content: [{
          type: "text",
          text: serializePage(
            "documents",
            documents,
            total,
            page,
            pageSize,
            ["uuid", "title", "type", "projectUuid", "proposalUuid", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_document - Get single Document details
  server.registerTool(
    "chorus_get_document",
    {
      description: "Get the detailed content of a single Document",
      inputSchema: z.object({
        documentUuid: z.string().describe("Document UUID"),
      }),
    },
    async ({ documentUuid }) => {
      const document = await documentService.getDocument(auth.companyUuid, documentUuid);
      if (!document) {
        return { content: [{ type: "text", text: "Document not found" }], isError: true };
      }
      const questionRounds = await questionRoundSummary("document", document.uuid);
      return {
        content: [{ type: "text", text: JSON.stringify({ ...document, questionRounds }, null, 2) }],
      };
    }
  );

  // chorus_get_proposals - Get Proposals list
  server.registerTool(
    "chorus_get_proposals",
    collectionToolConfig({
      description: "Get compact Proposal summaries and statuses. Use chorus_get_proposal for details.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        status: z.enum(["draft", "pending", "approved", "closed"]).optional().describe("Filter by status"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, status, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const skip = (page - 1) * pageSize;
      const { proposals, total } = await proposalService.listProposals({
        companyUuid: auth.companyUuid,
        projectUuid,
        skip,
        take: pageSize,
        status,
      });

      return {
        content: [{
          type: "text",
          text: serializePage(
            "proposals",
            proposals,
            total,
            page,
            pageSize,
            ["uuid", "title", "status", "projectUuid", "ideaUuid", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_task - Get Task details
  server.registerTool(
    "chorus_get_task",
    {
      description: "Get detailed information and context for a single Task. Includes `branches[]` — the branches and pull requests recorded for it, each with its status, and who or what reported that and when. Each pull request has the newest facts of its Git host (`reviews`, `checks`, `hasConflict`), its `readiness` (`ready`, or what is `missing` for the merge) and `watch` (whether Chorus watches it, or why not, and whom it wakes). Includes `delivery` — where this task's work goes: `mode` is `own_pr` (a pull request of its own) or `idea_branch`, which adds the idea's `branch`, the task's temporary `taskBranch`, and for each repository of the idea its `target` and pull request. Read it before you push. Includes `reviewScope` — when the task shares a branch with others, the `commitLine` that marks its commits and the `branches[]` they are on; a reviewer judges only those commits. Null otherwise.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ taskUuid }) => {
      const task = await taskService.getTask(auth.companyUuid, taskUuid, auth);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }
      // Inline reference read path (q6=a): surface the task's linked reference
      // artifacts so an authoring/review agent sees the evidence on the same
      // call. Additive + backward-compatible; no separate reference-read tool.
      const [references, questionRounds, branches, delivery, reviewScope] = await Promise.all([
        referenceArtifactService.listReferences({
          companyUuid: auth.companyUuid,
          targetType: "task",
          targetUuid: task.uuid,
        }),
        questionRoundSummary("task", task.uuid),
        listTaskBranches(auth.companyUuid, task.uuid).then(withWatch),
        getTaskDelivery(auth.companyUuid, task.uuid),
        getReviewScope(prisma, auth.companyUuid, task.uuid),
      ]);
      return {
        content: [{ type: "text", text: JSON.stringify({ ...task, references, questionRounds, branches, delivery, reviewScope }, null, 2) }],
      };
    }
  );

  // chorus_list_tasks - List Tasks
  server.registerTool(
    "chorus_list_tasks",
    collectionToolConfig({
      description: "List compact Task summaries for a project. Use chorus_get_task for full details.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        status: z.enum(["open", "assigned", "in_progress", "to_verify", "done", "closed"]).optional().describe("Filter by status"),
        priority: z.enum(["low", "medium", "high"]).optional().describe("Filter by priority"),
        proposalUuids: zArray(z.string()).optional().describe("Filter tasks by proposal UUIDs"),
        ideaUuid: z.string().optional().describe("Filter to Quick Tasks directly linked to this Idea"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, status, priority, proposalUuids, ideaUuid, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const skip = (page - 1) * pageSize;
      const { tasks, total } = await taskService.listTasks({
        companyUuid: auth.companyUuid,
        viewer: auth,
        projectUuid,
        skip,
        take: pageSize,
        status,
        priority,
        proposalUuids,
        ideaUuid,
      });

      return {
        content: [{
          type: "text",
          text: serializePage(
            "tasks",
            tasks.map((task) => ({ ...task, ...(task.block && { blocked: true }) })),
            total,
            page,
            pageSize,
            ["uuid", "title", "status", "priority", "projectUuid", "proposalUuid", "assigneeUuid", "blocked", "storyPoints", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_activity - Get project activity stream
  server.registerTool(
    "chorus_get_activity",
    collectionToolConfig({
      description: "Get the paginated activity stream for a project. Activities have no separate single-resource get tool, so rows include their full workflow data.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const skip = (page - 1) * pageSize;
      const { activities, total } = await activityService.listActivities({
        companyUuid: auth.companyUuid,
        viewer: auth,
        projectUuid,
        skip,
        take: pageSize,
      });

      return {
        content: [{
          type: "text",
          text: serializeAuthoritativePage(
            "activities",
            activities,
            total,
            page,
            pageSize,
          ),
        }],
      };
    }
  );

  // chorus_add_comment - Add a comment
  server.registerTool(
    "chorus_add_comment",
    {
      description: "Add a comment to an Idea/Proposal/Task/Document",
      inputSchema: z.object({
        targetType: z.enum(["idea", "proposal", "task", "document"]).describe("Target type"),
        targetUuid: z.string().describe("Target UUID"),
        content: z.string().describe("Comment content"),
        reviewRequestUuid: z.uuid().optional().describe("Request ID from chorus_request_review when answering it with a verdict"),
        replyToCommentUuid: z.string().optional().describe("When you mention an admin who gets your messages on an external provider: answer in the conversation of this comment of theirs on the same item. Otherwise the current conversation is used."),
      }),
    },
    async ({ targetType, targetUuid, content, replyToCommentUuid, reviewRequestUuid }) => {
      try {
        const comment = await commentService.createComment({
          replyToCommentUuid,
          reviewRequestUuid,
          mayBeVerdict: true,
          companyUuid: auth.companyUuid,
          targetType,
          targetUuid,
          content,
          authorType: "agent",
          authorUuid: auth.actorUuid,
          auth,
        });

        // Resolve projectUuid from the target entity
        const projectUuid = await commentService.resolveProjectUuid(targetType, targetUuid, auth.companyUuid);
        if (projectUuid) {
          await activityService.createActivity({
            companyUuid: auth.companyUuid,
            projectUuid,
            targetType: targetType as "idea" | "proposal" | "task" | "document",
            targetUuid,
            actorType: "agent",
            actorUuid: auth.actorUuid,
            action: "comment_added",
          });
        }

        return {
          content: [{ type: "text", text: JSON.stringify({
            uuid: comment.uuid, targetType, targetUuid, replyToCommentUuidUsed: comment.replyToCommentUuidUsed,
            review: comment.review,
          }, null, 2) }],
        };
      } catch (error) {
        if (error instanceof Error && error.message.includes("not found")) {
          return { content: [{ type: "text", text: `${targetType} not found` }], isError: true };
        }
        throw error;
      }
    }
  );

  // chorus_request_review - Structured Team review request (the only review-session route)
  server.registerTool(
    "chorus_request_review",
    {
      description: "Ask for a review of a task, a proposal or a whole Idea (targetType idea = code review). Leave reviewerUuid out and Chorus picks the reviewer: an online member of the review role of the Team that applies, within its plan limit, never an author of the work and never you. The answer is { decision: \"requested\", reviewerUuid, ... }: Chorus posted the review request comment and woke ONLY that reviewer in an isolated review session (review:<type>:<uuid>; a re-review of the same target resumes it), so end your turn. Or it is { decision: \"self_review\", reason }: nobody else can review now, so start your own reviewer sub-agent. Asking again for the same round and unchanged work returns the open request while its reviewer is available and still has the review waiting or running, and otherwise asks for a new review. A round above 3 is refused: stop and ask a person. With reviewerUuid the request goes to that agent, unless it is an author. Use this instead of a hand-written review comment: plain comments never start a review session.",
      inputSchema: z.object({
        targetType: z.enum(["task", "proposal", "idea"]).describe("Review target: task, proposal, or idea (whole-Idea code review)"),
        targetUuid: z.string().describe("Target UUID"),
        reviewerUuid: z.string().optional().describe("Leave out to let Chorus pick the reviewer. A named reviewer must differ from the caller and must not be an author of the work"),
        round: z.number().int().min(1).describe("Current review round (1-3). A higher round is refused: ask a person to decide"),
        note: z.string().optional().describe("Optional extra instructions appended to the request"),
        branch: z.string().optional().describe("Only for an idea: which `reviewGroups[].branch` to review. Needed when more than one of them is not merged yet"),
        reviewKind: z.enum(["full", "new_commits"]).optional().describe("Only for an idea with `reviewGroups[]`: the whole diff, or only what came after the last passed review. Without it, `new_commits` once an open pull request of the branch has a passed review"),
      }),
    },
    async ({ targetType, targetUuid, reviewerUuid, round, note, branch, reviewKind }) => {
      try {
        const result = await reviewRequestService.requestReview({
          companyUuid: auth.companyUuid, actorUuid: auth.actorUuid, auth,
          targetType, targetUuid, reviewerUuid, round, note, branch, reviewKind,
        });
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        if (error instanceof reviewRequestService.ReviewRequestError) {
          return { content: [{ type: "text", text: `Review request rejected: ${error.message}` }], isError: true };
        }
        throw error;
      }
    }
  );

  server.registerTool(
    "chorus_report_capabilities",
    {
      description: 'Replace your capability inventory at session start. Send identifiers only, never secrets, values or contents. Use source "builtin" for items that ship with the agent itself, which the dashboard hides, and "unknown" when you cannot tell where an item comes from. claude_code_version is the Claude Code version, or "codex-<version>" for Codex.',
      inputSchema: capabilityReport,
    },
    async (report) => ({
      content: [{ type: "text", text: JSON.stringify(await reportCapabilities(auth.actorUuid, report)) }],
    })
  );

  // chorus_checkin - Agent heartbeat check-in
  server.registerTool(
    "chorus_checkin",
    collectionToolConfig({
      description:
        "Agent check-in. Returns agent identity, activeProjects (project name + active-idea count, NOT an idea list), projectTeams (owner-private Team context for active/request-scoped projects), and up to 5 unread notifications (auto-marked read). Use chorus_get_project_team for another project and chorus_get_my_assignments for the full idea/task list.",
      inputSchema: z.object({}),
    }),
    async () => {
      const result = await checkinService.buildCheckinResponse(auth);
      return {
        content: [{ type: "text", text: serializeBoundedAggregate(result) }],
      };
    }
  );

  // chorus_get_my_assignments - Get own claimed Ideas + Tasks
  server.registerTool(
    "chorus_get_my_assignments",
    collectionToolConfig({
      description:
        "Get the agent's FULL idea/task tracker, grouped by project — the on-demand full list (chorus_checkin only returns an activeProjects project→count distribution). Returns { ideaTracker, taskTracker } where ideaTracker carries per-idea derivedStatus + proposal/task counts and taskTracker carries acceptance criteria progress.",
      inputSchema: z.object({}),
    }),
    async () => {
      const result = await assignmentService.getMyAssignments(auth, auth.projectUuids);
      const ideaTracker = compactTracker(
        result.ideaTracker,
        "ideas",
        ["uuid", "title", "status", "parentUuid", "proposals", "tasks"],
      );
      const taskTracker = compactTracker(
        result.taskTracker,
        "tasks",
        ["uuid", "title", "status", "priority", "proposalUuid", "acceptanceSummary", "blocked"],
      );

      return {
        content: [{
          type: "text",
          text: serializeBoundedAggregate({ ideaTracker, taskTracker }),
        }],
      };
    }
  );

  // chorus_get_my_queue - What an agent works on now and what comes next
  server.registerTool(
    "chorus_get_my_queue",
    collectionToolConfig({
      description:
        "Get your work queue: the tasks you work on now, those in progress but not active, and what comes next, in the intended order. Task `blockers` show dependencies, manual flags and human waits. A `nextUp` task with an open question or approval request stays in order with `ready: false`. If it is not ready and has no listed blocker, the agent may lack edit access or the wait may be hidden from the reader. The `waiting` list shows standalone human waits. When a long group is cut, `totals` still has the full counts.",
      inputSchema: z.object({
        agentUuid: z.string().uuid().optional()
          .describe("Another agent's UUID; only agents with the PM or admin preset may name one. Omit for your own queue."),
      }),
    }),
    async ({ agentUuid = auth.actorUuid }) => {
      if (agentUuid !== auth.actorUuid && !hasPmOrAdminPreset(auth)) {
        return { content: [{ type: "text", text: "Forbidden" }], isError: true };
      }
      const queue = await getAgentQueue(auth, agentUuid, { projectUuids: auth.projectUuids });
      if (!queue) {
        return { content: [{ type: "text", text: "Agent not found" }], isError: true };
      }
      return { content: [{ type: "text", text: serializeAgentQueue(queue) }] };
    }
  );

  // chorus_get_available_ideas - Get claimable Ideas
  server.registerTool(
    "chorus_get_available_ideas",
    collectionToolConfig({
      description: "Get up to 50 compact Idea summaries available to claim in a project (status=open). This is a bounded discovery result, so total equals the returned candidate count.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
      }),
    }),
    async ({ projectUuid }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const { ideas } = await assignmentService.getAvailableItems(
        auth.companyUuid,
        projectUuid,
        true,
        false,
        undefined,
        auth
      );

      return {
        content: [{
          type: "text",
          text: serializePage(
            "ideas",
            ideas.slice(0, 100),
            ideas.length,
            1,
            100,
            ["uuid", "title", "status", "projectUuid", "parentUuid", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_available_tasks - Get claimable Tasks
  server.registerTool(
    "chorus_get_available_tasks",
    collectionToolConfig({
      description: "Get up to 50 compact Task summaries available to claim in a project (status=open). This is a bounded discovery result, so total equals the returned candidate count.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        proposalUuids: zArray(z.string()).optional().describe("Filter tasks by proposal UUIDs"),
      }),
    }),
    async ({ projectUuid, proposalUuids }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const { tasks } = await assignmentService.getAvailableItems(
        auth.companyUuid,
        projectUuid,
        false,
        true,
        proposalUuids,
        auth
      );

      return {
        content: [{
          type: "text",
          text: serializePage(
            "tasks",
            tasks.slice(0, 100),
            tasks.length,
            1,
            100,
            ["uuid", "title", "status", "priority", "projectUuid", "proposalUuid", "storyPoints", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_idea - Get single Idea details
  server.registerTool(
    "chorus_get_idea",
    {
      description: "Get detailed information for a single Idea. Includes `derivedStatus` / `badgeHint` (server-computed lifecycle status: union of approved-proposal and directly linked Quick Tasks; themes roll up from children), `featureBranch` (whether the idea has its own feature branch: read `enabled`; `fixed` means work has started), `featureBranchName` (the branch its work goes to: `name`, `source` and `fixed`; null while `featureBranch.enabled` is false), `reports[]` — full content of the idea's completion reports, newest first, and `repositories[]` — the recorded branches and pull requests, each with its status, and who or what reported that and when, and for each pull request its `readiness` and `watch`, as in chorus_get_task. Includes `reviewGroups[]` — for each branch that several tasks share, the review `state` of its pull requests, whether they may leave draft (`canLeaveDraft`) and what is `missing`; and `pullRequestsMerged` — null without a shared pull request.",
      inputSchema: z.object({
        ideaUuid: z.string().describe("Idea UUID"),
      }),
    },
    async ({ ideaUuid }) => {
      // getIdeaWithDerivedStatus = getIdea + the shared derived-status
      // computation (tracker/dashboard parity), so hooks can gate on
      // `derivedStatus` instead of re-deriving completion client-side.
      const idea = await ideaService.getIdeaWithDerivedStatus(auth.companyUuid, ideaUuid, auth);
      if (!idea) {
        return { content: [{ type: "text", text: "Idea not found" }], isError: true };
      }
      // Inline reference read path (q6=a): surface the idea's linked reference
      // artifacts so an authoring/review agent sees the evidence on the same
      // call. Additive + backward-compatible; mirrors get_task / get_proposal.
      const [references, repositories, reviewGroups] = await Promise.all([
        referenceArtifactService.listReferences({
          companyUuid: auth.companyUuid,
          targetType: "idea",
          targetUuid: idea.uuid,
        }),
        listIdeaBranches(auth.companyUuid, idea.uuid)
          .then((found) => Promise.all(found.map(async (repository) => ({ ...repository, branches: await withWatch(repository.branches) })))),
        listReviewGroups(prisma, { companyUuid: auth.companyUuid, ideaUuid: idea.uuid }),
      ]);
      return {
        content: [{ type: "text", text: JSON.stringify({ ...idea, references, repositories, reviewGroups, pullRequestsMerged: pullRequestsMerged(reviewGroups) }, null, 2) }],
      };
    }
  );

  // chorus_get_proposal - Get a single Proposal as a section-scoped view
  server.registerTool(
    "chorus_get_proposal",
    {
      description:
        "Get a single Proposal, the `repositories[]` it changes and its ordered task sets (`taskSetDrafts[]`), sliced into one section to avoid oversized payloads; an approved Proposal with sets also has `taskSets[]` (each set's UUID, status, position and task UUIDs), which is where the result of chorus_pm_request_task_set shows. Start with the default `basic` view to see what exists, then drill into a heavier section using the same `proposalUuid`.",
      inputSchema: z.object({
        proposalUuid: z.string().describe("Proposal UUID"),
        section: z
          .enum(["basic", "documents", "tasks", "full"])
          .optional()
          .describe(
            "Which slice to return (default `basic`). `basic`: metadata + a lightweight index of document drafts (uuid, type, title, contentLength) and task drafts (uuid, title, priority, storyPoints, acceptanceCriteriaCount, dependsOnDraftUuids) — no content. `documents`: metadata + FULL document drafts (with content). `tasks`: metadata + FULL task drafts (descriptions + acceptance criteria). `full`: everything in one payload. Every response echoes the view in a `section` field."
          ),
      }),
    },
    async ({ proposalUuid, section }) => {
      const view = section ?? "basic";
      const proposal = await proposalService.getProposalSection(auth.companyUuid, proposalUuid, view);
      if (!proposal) {
        return { content: [{ type: "text", text: "Proposal not found" }], isError: true };
      }
      // Inline reference read path (q6=a): surface the proposal's linked
      // reference artifacts alongside every section view. Additive +
      // backward-compatible; no separate reference-read tool.
      const [references, questionRounds, taskSets] = await Promise.all([
        referenceArtifactService.listReferences({
          companyUuid: auth.companyUuid,
          targetType: "proposal",
          targetUuid: proposal.uuid,
        }),
        questionRoundSummary("proposal", proposal.uuid),
        listTaskSets(auth.companyUuid, proposal.uuid),
      ]);
      return {
        // Only a proposal with sets has `taskSets`, so every other proposal reads as before.
        content: [{ type: "text", text: JSON.stringify({ ...proposal, ...(taskSets.length && { taskSets }), references, questionRounds }, null, 2) }],
      };
    }
  );

  // chorus_get_unblocked_tasks - Get tasks ready to start
  server.registerTool(
    "chorus_get_unblocked_tasks",
    collectionToolConfig({
      description: "Get compact Task summaries that are ready to start. Leaves out tasks with unfinished dependencies, a manual block, an open question, or an open approval request. Use chorus_get_task for full details.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        proposalUuids: zArray(z.string()).optional().describe("Filter tasks by proposal UUIDs"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ projectUuid, proposalUuids, page = 1, pageSize = 20 }) => {
      // Verify project exists
      const project = await projectService.getProjectByUuid(auth.companyUuid, projectUuid);
      if (!project) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      const { tasks, total } = await taskService.getUnblockedTasks({
        companyUuid: auth.companyUuid,
        viewer: auth,
        projectUuid,
        proposalUuids,
        skip: (page - 1) * pageSize,
        take: pageSize,
      });

      return {
        content: [{
          type: "text",
          text: serializePage(
            "tasks",
            tasks,
            total,
            page,
            pageSize,
            ["uuid", "title", "status", "priority", "projectUuid", "proposalUuid", "storyPoints", "createdAt", "updatedAt"],
          ),
        }],
      };
    }
  );

  // chorus_get_comments - Get comments list
  server.registerTool(
    "chorus_get_comments",
    collectionToolConfig({
      description: "Get paginated comments, newest first. Comments have no separate single-resource get tool, so rows include content and author details.",
      inputSchema: z.object({
        targetType: z.enum(["idea", "proposal", "task", "document", "schedule"]).describe("Target type"),
        targetUuid: z.string().describe("Target UUID"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ targetType, targetUuid, page = 1, pageSize = 20 }) => {
      const skip = (page - 1) * pageSize;
      const { comments, total } = await commentService.listComments({
        companyUuid: auth.companyUuid,
        targetType,
        targetUuid,
        skip,
        take: pageSize,
      });

      return {
        content: [{
          type: "text",
          text: serializeAuthoritativePage(
            "comments",
            comments,
            total,
            page,
            pageSize,
          ),
        }],
      };
    }
  );

  // chorus_get_notifications - Get notifications for the current Agent
  server.registerTool(
    "chorus_get_notifications",
    collectionToolConfig({
      description: "Get the list of notifications for the current Agent. By default, fetching unread notifications automatically marks them as read. Set autoMarkRead=false to keep them unread.",
      inputSchema: z.object({
        status: z.enum(["unread", "read", "all"]).default("unread").optional().describe("Filter by status"),
        limit: collectionPageSizeSchema.optional().describe("Items per page"),
        offset: z.number().int().nonnegative().default(0).optional().describe("Offset"),
        autoMarkRead: z.boolean().default(true).optional().describe("Automatically mark fetched unread notifications as read (default: true)"),
      }),
    }),
    async (params) => {
      const statusValue = params.status ?? "unread";
      const result = await notificationService.list({
        auth,
        companyUuid: auth.companyUuid,
        recipientType: auth.type,
        recipientUuid: auth.actorUuid,
        readFilter: statusValue === "unread" ? "unread" : statusValue === "read" ? "read" : "all",
        skip: params.offset ?? 0,
        take: params.limit ?? 20,
      });

      // Auto-mark fetched unread notifications as read
      if ((params.autoMarkRead ?? true) && statusValue === "unread" && result.notifications?.length > 0) {
        const unreadUuids = result.notifications
          .filter((n: { readAt?: string | null }) => !n.readAt)
          .map((n: { uuid: string }) => n.uuid);
        if (unreadUuids.length > 0) {
          await Promise.all(
            unreadUuids.map((uuid: string) =>
              notificationService.markRead(uuid, auth.companyUuid, auth.type, auth.actorUuid, auth).catch(() => {})
            )
          );
        }
      }

      const limit = params.limit ?? 20;
      const offset = params.offset ?? 0;
      return {
        content: [{
          type: "text" as const,
          text: serializeAuthoritativePage(
            "notifications",
            result.notifications,
            result.total,
            Math.floor(offset / limit) + 1,
            limit,
            { unreadCount: result.unreadCount },
          ),
        }],
      };
    }
  );

  // chorus_mark_notification_read - Mark notification(s) as read
  server.registerTool(
    "chorus_mark_notification_read",
    {
      description: "Mark notification(s) as read (single or all)",
      inputSchema: z.object({
        notificationUuid: z.string().optional().describe("Single notification UUID"),
        all: z.boolean().default(false).optional().describe("Whether to mark all as read"),
      }),
    },
    async (params) => {
      if (params.all) {
        await notificationService.markAllRead(auth.companyUuid, auth.type, auth.actorUuid, undefined, auth);
        return { content: [{ type: "text" as const, text: JSON.stringify({ success: true }, null, 2) }] };
      }
      if (!params.notificationUuid) {
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "notificationUuid or all=true required" }) }], isError: true };
      }
      await notificationService.markRead(params.notificationUuid, auth.companyUuid, auth.type, auth.actorUuid, auth);
      return { content: [{ type: "text" as const, text: JSON.stringify({ success: true }, null, 2) }] };
    }
  );

  // ===== Elaboration Tools =====

  // chorus_answer_elaboration - Answer elaboration questions
  server.registerTool(
    "chorus_answer_elaboration",
    {
      description: "Answer elaboration questions for an Idea. Submits answers for an elaboration round. When roundUuid is omitted, the Idea's single active (pending_answers) round is located automatically. When all required questions are answered, the round moves to validation. Also use this to record decisions made outside the formal elaboration flow — if the user clarified requirements in conversation, capture those decisions here as answers so they are persisted to the Idea as an audit trail.",
      inputSchema: z.object({
        ideaUuid: z.string().describe("Idea UUID"),
        roundUuid: z.string().optional().describe("Elaboration round UUID (optional; when omitted, the active round is located automatically)"),
        answers: zArray(answerItemSchema).describe("Answers to submit"),
      }),
    },
    async ({ ideaUuid, roundUuid, answers }) => {
      try {
        const round = await elaborationService.answerElaboration({
          companyUuid: auth.companyUuid,
          ideaUuid,
          roundUuid,
          actorUuid: auth.actorUuid,
          actorType: auth.type,
          answers,
        });

        return {
          content: [{ type: "text", text: JSON.stringify(round, null, 2) }],
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: error instanceof questionRoundService.QuestionRoundError && error.code === "ROUND_CLOSED"
            ? `Failed to answer elaboration: ${error.code}: ${error.message}`
            : `Failed to answer elaboration: ${error instanceof Error ? error.message : "Unknown error"}` }],
          isError: true,
        };
      }
    }
  );

  // chorus_get_elaboration - Get elaboration status and rounds for an Idea
  server.registerTool(
    "chorus_get_elaboration",
    {
      description: "Get the full elaboration state for an Idea, including all rounds, questions, answers, and a summary of progress.",
      inputSchema: z.object({
        ideaUuid: z.string().describe("Idea UUID"),
      }),
    },
    async ({ ideaUuid }) => {
      try {
        const elaboration = await elaborationService.getElaboration({
          companyUuid: auth.companyUuid,
          ideaUuid,
        });

        return {
          content: [{ type: "text", text: JSON.stringify(elaboration, null, 2) }],
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: `Failed to get elaboration: ${error instanceof Error ? error.message : "Unknown error"}` }],
          isError: true,
        };
      }
    }
  );

  // ===== Generic Question Round Tools =====

  const questionTargetSchema = z.enum(QUESTION_TARGET_TYPES).describe("Target type: idea, proposal, task or document");
  const questionActor = { type: "agent", uuid: auth.actorUuid };
  const questionResult = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
  // Coded service errors come back as {error: {code, message}} so callers can branch on the code.
  const codedError = (action: string, error: unknown) => ({
    content: [{
      type: "text" as const,
      text: error instanceof questionRoundService.QuestionRoundError || error instanceof approvalRequestService.ApprovalRequestError
        ? JSON.stringify({ error: { code: error.code, message: error.message } })
        : `Failed to ${action}: ${error instanceof Error ? error.message : "Unknown error"}`,
    }],
    isError: true,
  });

  // chorus_ask_questions - Open a question round on any target
  server.registerTool(
    "chorus_ask_questions",
    {
      description: "Open a round of structured questions on an Idea, Proposal, Task or Document. Only the target's owner may ask: the Idea assignee or Team product delegate, the Task assignee, or the Proposal/Document creator. Addressees default to your owner plus the Idea/Task creator, or for a Proposal/Document the linked Idea's creator. On an Idea this is the same as chorus_pm_start_elaboration.",
      inputSchema: z.object({
        targetType: questionTargetSchema,
        targetUuid: z.string().describe("Target UUID"),
        questions: zArray(questionItemSchema).describe("Questions to ask (1-15 per round)"),
        addressees: zArray(z.object({
          type: z.enum(["user", "agent"]).describe("Addressee type"),
          uuid: z.string().describe("User or agent UUID"),
        })).optional().describe("Who should answer (max 20). Omit to use the defaults."),
        depth: z.enum(["minimal", "standard", "comprehensive"]).optional().describe("Elaboration depth; Idea targets only"),
      }),
    },
    async ({ targetType, targetUuid, questions, addressees, depth }) => {
      try {
        return questionResult(await questionRoundService.openRound({
          companyUuid: auth.companyUuid,
          targetType,
          targetUuid,
          questions,
          addressees,
          depth,
          actor: questionActor,
        }));
      } catch (error) {
        return codedError("ask questions", error);
      }
    }
  );

  // chorus_answer_questions - Answer an open question round
  server.registerTool(
    "chorus_answer_questions",
    {
      description: "Answer questions in an open question round on an Idea, Proposal, Task or Document. When roundUuid is omitted, the target's open round is used. Answering needs read access to the target plus project editor access.",
      inputSchema: z.object({
        targetType: questionTargetSchema,
        targetUuid: z.string().describe("Target UUID"),
        roundUuid: z.string().optional().describe("Question round UUID (optional)"),
        answers: zArray(answerItemSchema).describe("Answers to submit"),
      }),
    },
    async ({ targetType, targetUuid, roundUuid, answers }) => {
      try {
        const { round } = await questionRoundService.answerRound({
          companyUuid: auth.companyUuid,
          targetType,
          targetUuid,
          roundUuid,
          answers,
          actor: questionActor,
        });
        return questionResult(round);
      } catch (error) {
        return codedError("answer questions", error);
      }
    }
  );

  // chorus_get_questions - Read every question round on a target
  server.registerTool(
    "chorus_get_questions",
    {
      description: "Get every question round on an Idea, Proposal, Task or Document, with questions, answers and statuses, plus whether a round is open.",
      inputSchema: z.object({
        targetType: questionTargetSchema,
        targetUuid: z.string().describe("Target UUID"),
      }),
    },
    async ({ targetType, targetUuid }) => {
      try {
        const state = await questionRoundService.getQuestionState({ companyUuid: auth.companyUuid, targetType, targetUuid });
        return questionResult({ targetType, targetUuid, ...state });
      } catch (error) {
        return codedError("get questions", error);
      }
    }
  );

  // chorus_resolve_question_round - Close an answered round (opener only)
  server.registerTool(
    "chorus_resolve_question_round",
    {
      description: "Resolve an answered question round on a Proposal, Task or Document once you have used the answers. Only the round's opener may resolve. Idea rounds close when the Idea's elaboration is resolved.",
      inputSchema: z.object({
        roundUuid: z.string().describe("Question round UUID"),
      }),
    },
    async ({ roundUuid }) => {
      try {
        return questionResult(await questionRoundService.resolveRound({ companyUuid: auth.companyUuid, roundUuid, actor: questionActor }));
      } catch (error) {
        return codedError("resolve question round", error);
      }
    }
  );

  // chorus_withdraw_question_round - Withdraw an open round (opener only)
  server.registerTool(
    "chorus_withdraw_question_round",
    {
      description: "Withdraw an open question round that is no longer needed. Only the round's opener may withdraw (on an Idea, its owner or an idea:admin gateway).",
      inputSchema: z.object({
        roundUuid: z.string().describe("Question round UUID"),
      }),
    },
    async ({ roundUuid }) => {
      try {
        return questionResult(await questionRoundService.withdrawRound({
          companyUuid: auth.companyUuid,
          roundUuid,
          actor: questionActor,
          actorIsIdeaAdmin: auth.permissions.includes("idea:admin"),
        }));
      } catch (error) {
        return codedError("withdraw question round", error);
      }
    }
  );

  // ===== Approval Request Tools (no tool answers a request: people answer in the UI) =====

  // chorus_request_approval - Ask a person for one decision
  server.registerTool(
    "chorus_request_approval",
    {
      description: "Ask a person for one decision with fixed answers on an Idea, Proposal, Task or Document. You do not have to own it. The request waits in the person's Pending list, and their answer wakes you, so end your turn after asking. Raising the same question again while it is open returns the open request (existing: true). Not for deploys, proposal approval or task verification, which have their own steps.",
      inputSchema: z.object({
        targetType: questionTargetSchema,
        targetUuid: z.string().describe("Target UUID"),
        question: z.string().describe(`The decision to make, on one line (max ${APPROVAL_LIMITS.question} characters)`),
        options: zArray(z.object({
          id: z.string().describe("Answer identifier on one line, returned to you with the answer"),
          label: z.string().describe(`Button text on one line (max ${APPROVAL_LIMITS.optionLabel} characters)`),
          description: z.string().optional().describe("What choosing this answer means"),
        })).describe(`Allowed answers (${APPROVAL_LIMITS.optionsMin}-${APPROVAL_LIMITS.optionsMax})`),
        recommendedOptionId: z.string().optional().describe("The answer you recommend"),
        details: z.string().optional().describe(`Background in Markdown (max ${APPROVAL_LIMITS.details} characters)`),
        links: zArray(z.object({
          label: z.string().describe("Link text"),
          url: z.string().describe("http or https URL"),
        })).optional().describe(`Evidence links (max ${APPROVAL_LIMITS.links})`),
        addressees: zArray(z.object({
          type: z.literal("user").describe("Only people can answer"),
          uuid: z.string().describe("User UUID"),
        })).optional().describe("Who should answer. Omit to ask your owner."),
        reference: z.string().optional().describe(`Text for your own use, returned unchanged; the message that wakes you shows it on one line (max ${APPROVAL_LIMITS.reference} characters)`),
      }),
    },
    async (params) => {
      try {
        return questionResult(await approvalRequestService.createRequest({ ...params, companyUuid: auth.companyUuid, actor: questionActor }));
      } catch (error) {
        return codedError("request approval", error);
      }
    }
  );

  // chorus_get_approval_requests - Read the requests on a target
  server.registerTool(
    "chorus_get_approval_requests",
    collectionToolConfig({
      description: "Get the approval requests on an Idea, Proposal, Task or Document, newest first, with their status, answer and note.",
      inputSchema: z.object({
        targetType: questionTargetSchema,
        targetUuid: z.string().describe("Target UUID"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ targetType, targetUuid, page, pageSize }) => {
      try {
        const target = { companyUuid: auth.companyUuid, targetType, targetUuid };
        const [requests, total] = await Promise.all([
          approvalRequestService.listForTarget({ ...target, skip: (page - 1) * pageSize, take: pageSize }),
          approvalRequestService.countForTarget(target),
        ]);
        return { content: [{ type: "text", text: serializeAuthoritativePage("requests", requests, total, page, pageSize) }] };
      } catch (error) {
        return codedError("get approval requests", error);
      }
    }
  );

  // chorus_withdraw_approval_request - Take back an open request (the agent that has it only)
  server.registerTool(
    "chorus_withdraw_approval_request",
    {
      description: "Withdraw your own open approval request when the decision is no longer needed.",
      inputSchema: z.object({
        requestUuid: z.string().describe("Approval request UUID"),
      }),
    },
    async ({ requestUuid }) => {
      try {
        return questionResult(await approvalRequestService.withdrawRequest({ companyUuid: auth.companyUuid, actor: questionActor, requestUuid }));
      } catch (error) {
        return codedError("withdraw approval request", error);
      }
    }
  );

  // ===== Project Group Tools =====

  // chorus_get_project_groups - List all project groups
  server.registerTool(
    "chorus_get_project_groups",
    collectionToolConfig({
      description: "List compact project-group summaries.",
      inputSchema: z.object({
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ page = 1, pageSize = 20 }) => {
      const result = await projectGroupService.listProjectGroups(auth.companyUuid, auth);
      const skip = (page - 1) * pageSize;
      return {
        content: [{
          type: "text",
          text: serializePage(
            "groups",
            result.groups.slice(skip, skip + pageSize),
            result.total,
            page,
            pageSize,
            ["uuid", "name", "visibility", "accessLevel", "canManage", "canCreateProject", "accessInitialized", "projectCount", "createdAt", "updatedAt"],
            undefined,
            { ungroupedCount: result.ungroupedCount },
          ),
        }],
      };
    }
  );

  // chorus_get_project_group - Get a single project group by UUID
  server.registerTool(
    "chorus_get_project_group",
    {
      description: "Get a single project group by UUID with its projects list.",
      inputSchema: z.object({
        groupUuid: z.string().describe("Project Group UUID"),
        includeMembers: z.boolean().optional().describe("Include the explicit roster; requires your owner's explicit group membership"),
      }),
    },
    async ({ groupUuid, includeMembers }) => {
      const group = await projectGroupService.getProjectGroup(auth.companyUuid, groupUuid, auth);
      if (!group) {
        return { content: [{ type: "text", text: "Project group not found" }], isError: true };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(
          includeMembers ? { ...group, members: await listGroupMembers(auth, groupUuid) } : group, null, 2,
        ) }],
      };
    }
  );

  // chorus_get_group_dashboard - Get aggregated dashboard stats for a project group
  server.registerTool(
    "chorus_get_group_dashboard",
    collectionToolConfig({
      description: "Get aggregated dashboard stats for a project group (project count, tasks, completion rate, ideas, proposals, activity stream).",
      inputSchema: z.object({
        groupUuid: z.string().describe("Project Group UUID"),
      }),
    }),
    async ({ groupUuid }) => {
      const dashboard = await projectGroupService.getGroupDashboard(auth.companyUuid, groupUuid, auth);
      if (!dashboard) {
        return { content: [{ type: "text", text: "Project group not found" }], isError: true };
      }
      return {
        content: [{ type: "text", text: serializeBoundedAggregate(dashboard) }],
      };
    }
  );

  // chorus_search_mentionables - Search for @mentionable users and agents
  server.registerTool(
    "chorus_search_mentionables",
    collectionToolConfig({
      description: "Search for users and agents that can be @mentioned. Supply both entityType and entityUuid to restrict candidates to actors who can view that entity's project; the caller also needs viewer access. Returns name, type, and UUID. Use the UUID to write mentions as @[Name](type:uuid) in comment/description text. For results of type \"agent\" the entry also carries `online` (boolean: true iff the agent currently has a live daemon connection) and `activeCount` (number of tasks/resources its daemon is running or has queued; 0 when offline). User results do not carry these fields.",
      inputSchema: z.object({
        query: z.string().describe("Name or keyword to search"),
        limit: z.number().int().positive().max(100).optional().default(10).describe("Max results to return (default 10, maximum 100)"),
        entityType: z.enum(["idea", "task", "proposal", "document"]).optional().describe("Entity kind for project-scoped candidates; supply with entityUuid"),
        entityUuid: z.string().min(1).optional().describe("Entity UUID for project-scoped candidates; supply with entityType"),
      }),
    }),
    async ({ query, limit, entityType, entityUuid }) => {
      const results = await mentionService.searchMentionables({
        companyUuid: auth.companyUuid,
        query,
        actorType: auth.type,
        actorUuid: auth.actorUuid,
        ownerUuid: auth.ownerUuid,
        limit,
        entityType,
        entityUuid,
      });
      return {
        content: [{
          type: "text",
          text: serializePage(
            "results",
            results.slice(0, limit),
            results.length,
            1,
            limit,
            ["uuid", "name", "type", "online", "activeCount"],
          ),
        }],
      };
    }
  );

  // chorus_search - Search across all entity types
  server.registerTool(
    "chorus_search",
    collectionToolConfig({
      description: "Search compact summaries across tasks, ideas, proposals, documents, projects, and project groups. A canonical UUID query performs tenant-scoped exact lookup first; text search is the fallback. Prefer this tool for discovery, use paginated list tools only for browsing, and call the entity's single-resource get tool for full details.",
      inputSchema: z.object({
        query: z.string().describe("Canonical entity UUID for exact lookup, or text matching title, description, and content"),
        scope: z.enum(["global", "group", "project"]).optional().default("global").describe("Search scope"),
        scopeUuid: z.string().optional().describe("Project group UUID (scope=group) or project UUID (scope=project)"),
        entityTypes: zArray(z.enum(["task", "idea", "proposal", "document", "project", "project_group"])).optional().describe("Entity types to search (default: all). Example: [\"task\", \"idea\"]"),
      }),
    }),
    async ({ query, scope, scopeUuid, entityTypes }) => {
      const types = entityTypes?.length ? entityTypes : [
        "task", "idea", "proposal", "document", "project", "project_group",
      ] as searchService.EntityType[];
      const permittedTypes = types.filter((type) =>
        auth.permissions.includes(`${type === "project_group" ? "project" : type}:read`),
      );
      const result = permittedTypes.length ? await searchService.search({
        companyUuid: auth.companyUuid,
        auth,
        projectUuids: auth.projectUuids,
        query,
        scope,
        scopeUuid,
        entityTypes: permittedTypes,
        limit: 50,
      }) : {
        results: [],
        counts: { tasks: 0, ideas: 0, proposals: 0, documents: 0, projects: 0, projectGroups: 0 },
      };
      const rows = result.results.map((row) => ({
        ...compactCollectionRow(
          row,
          ["entityType", "uuid", "title", "status", "projectUuid", "projectName", "updatedAt"],
          ["title", "projectName"],
        ),
        snippet: truncatePreviewText(row.snippet),
      }));
      return {
        content: [{
          type: "text",
          text: serializeBoundedCollection({
            collectionKey: "results",
            rows,
            total: Object.values(result.counts).reduce((sum, count) => sum + count, 0),
            page: 1,
            pageSize: 50,
            extra: { counts: result.counts },
          }),
        }],
      };
    }
  );

  // ===== Task Creation & Editing Tools =====

  // chorus_create_tasks - Batch create tasks (migrated from pm.ts, available to all roles)
  server.registerTool(
    "chorus_create_tasks",
    {
      description:
        "Batch-create tasks in a project — either Quick Task mode (omit proposalUuid) or linked to a proposal (pass proposalUuid): an approved one, or a draft one for design tasks (`isDesign`). Every task must include at least one acceptance criterion, or the whole batch is rejected.",
      inputSchema: z.object({
        projectUuid: z.string().describe("Project UUID"),
        ideaUuid: z.string().optional().describe("Quick Task mode only: link every task in the batch to this Idea (same project, not a theme). Rejected with proposalUuid."),
        proposalUuid: z.string().optional().describe("Associated Proposal UUID. Omit for Quick Task mode (bug fixes, small features, post-delivery patches; flow: create → claim → execute → verify → done); pass it to link to an approved proposal in the traditional AI-DLC flow, or to a draft proposal for its design tasks. Intra-batch dependencies use draftUuid + dependsOnDraftUuids; dependencies on existing tasks use dependsOnTaskUuids."),
        tasks: zArray(z.object({
          title: z.string().describe("Task title"),
          description: z.string().optional().describe("Task description"),
          priority: z.enum(["low", "medium", "high"]).optional().describe("Priority"),
          storyPoints: z.number().optional().describe(`Effort estimate (${TASK_STORY_POINTS_HINT})`),
          isDeploy: z.boolean().optional().describe("Mark the task as a deployment"),
          isDesign: z.boolean().optional().describe("Mark the task as the design work of its proposal, so working on it does not start development of the idea. Requires proposalUuid; cannot be changed later."),
          taskSetUuid: z.string().optional().describe("The set of the task. Required when the proposal has sets (`taskSets[]` of chorus_get_proposal), except for a design task; leave out otherwise."),
          acceptanceCriteriaItems: zArray(z.object({
            description: z.string().trim().max(MAX_CRITERION_DESCRIPTION_LENGTH).describe(`Criterion description (at most ${MAX_CRITERION_DESCRIPTION_LENGTH} characters)`),
            required: z.boolean().optional().describe("Whether this criterion is required (default: true)"),
          }), MAX_CRITERIA_PER_WRITE).optional().describe(`Structured acceptance criteria items — REQUIRED: at least one item with a non-blank description per task, at most ${MAX_CRITERIA_PER_WRITE} per task`),
          draftUuid: z.string().optional().describe("Temporary UUID for intra-batch dependsOnDraftUuids references"),
          dependsOnDraftUuids: zArray(z.string()).optional().describe("Dependent draftUuid list within this batch"),
          dependsOnTaskUuids: zArray(z.string()).optional().describe("Dependent existing Task UUID list"),
          references: zArray(referenceInlineItemSchema).optional().describe("Optional reference artifacts to attach to this task (fail-soft per item)"),
          // A per-task ideaUuid would otherwise be stripped silently by zod, leaving
          // the task unlinked. Reject it and point to the top-level field instead.
          ideaUuid: z.never({ error: PER_TASK_IDEA_UUID_ERROR }).optional().describe("Not supported per task — set the top-level ideaUuid to link the whole batch to an Idea"),
        }), MAX_TASKS_PER_CREATE).describe(`Task list (at most ${MAX_TASKS_PER_CREATE} tasks and ${MAX_CRITERIA_PER_CREATE} acceptance criteria in total)`),
      }),
    },
    async ({ projectUuid, proposalUuid, ideaUuid, tasks }) => {
      if (!(await projectExists(auth.companyUuid, projectUuid))) {
        return { content: [{ type: "text", text: "Project not found" }], isError: true };
      }

      // createTaskBatch checks design tasks too; checked up front so the refusal names the rule.
      const hasDesignTask = tasks.some((task) => task.isDesign);
      if (hasDesignTask && (!proposalUuid || ideaUuid)) {
        return { content: [{ type: "text", text: taskService.DESIGN_TASK_LINK_MESSAGE }], isError: true };
      }

      // Direct Idea link is Quick Task mode only (proposal tasks reach their Idea
      // via the proposal). Validate once up front so the batch is all-or-nothing.
      if (ideaUuid) {
        try {
          await taskService.assertValidTaskIdeaLink(auth.companyUuid, { projectUuid, proposalUuid, ideaUuid }, auth);
        } catch (error) {
          return { content: [{ type: "text", text: error instanceof Error ? error.message : "Invalid ideaUuid" }], isError: true };
        }
      }

      let expectedProposalStatus: string | undefined;
      if (proposalUuid) {
        const proposal = await proposalService.getProposalByUuid(auth.companyUuid, proposalUuid);
        if (!proposal || (hasDesignTask && proposal.projectUuid !== projectUuid)) {
          return { content: [{ type: "text", text: "Proposal not found" }], isError: true };
        }
        expectedProposalStatus = proposal.status;
        if (hasDesignTask && proposal.status === "closed") {
          return { content: [{ type: "text", text: taskService.DESIGN_TASK_CLOSED_PROPOSAL_MESSAGE }], isError: true };
        }
      }

      // Acceptance criteria are mandatory. Pre-validate every task BEFORE creating
      // any, so a single AC-less task rejects the whole batch (no half-created set).
      for (const task of tasks) {
        if (!hasNonEmptyAcceptanceCriteria(task.acceptanceCriteriaItems)) {
          return {
            content: [{ type: "text", text: `Task "${task.title}": ${ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE}` }],
            isError: true,
          };
        }
      }

      const taskInputs = tasks.map(task => ({
        companyUuid: auth.companyUuid,
        projectUuid,
        title: task.title,
        description: task.description || null,
        priority: task.priority,
        storyPoints: task.storyPoints ?? null,
        ...(task.isDeploy !== undefined && { isDeploy: task.isDeploy }),
        ...(task.isDesign !== undefined && { isDesign: task.isDesign }),
        proposalUuid: proposalUuid || null,
        ...(expectedProposalStatus !== undefined && { expectedProposalStatus }),
        ideaUuid: ideaUuid || null,
        ...(task.taskSetUuid && { taskSetUuid: task.taskSetUuid }),
        createdByUuid: auth.actorUuid,
        viewer: auth,
        acceptanceCriteriaItems: task.acceptanceCriteriaItems ?? [],
      }));
      // Tasks and their criteria are saved together: a failure saves none of the batch.
      let createdTasks: Awaited<ReturnType<typeof taskService.createTaskBatch>>;
      try {
        createdTasks = await taskService.createTaskBatch(taskInputs);
      } catch (error) {
        const aboutSets = error instanceof ApiError && (error.code.startsWith("TASK_SET_") || tasks.some((task) => task.taskSetUuid));
        if (!aboutSets) throw error;
        return setRefusal(error);
      }

      const draftToTaskUuidMap: Record<string, string> = {};
      for (let i = 0; i < tasks.length; i++) {
        if (tasks[i].draftUuid) {
          draftToTaskUuidMap[tasks[i].draftUuid!] = createdTasks[i].uuid;
        }
      }

      const warnings: string[] = [];
      const referenceErrors: Array<Record<string, unknown>> = [];
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i];
        const realUuid = createdTasks[i].uuid;

        if (task.dependsOnDraftUuids) {
          for (const draftUuid of task.dependsOnDraftUuids) {
            const depRealUuid = draftToTaskUuidMap[draftUuid];
            if (!depRealUuid) {
              warnings.push(`Task "${task.title}": draftUuid "${draftUuid}" not found in this batch`);
              continue;
            }
            try {
              await taskService.addTaskDependency(auth.companyUuid, realUuid, depRealUuid);
            } catch (error) {
              warnings.push(`Task "${task.title}" -> draftUuid "${draftUuid}": ${error instanceof Error ? error.message : "unknown error"}`);
            }
          }
        }

        if (task.dependsOnTaskUuids) {
          for (const depUuid of task.dependsOnTaskUuids) {
            try {
              await taskService.addTaskDependency(auth.companyUuid, realUuid, depUuid);
            } catch (error) {
              warnings.push(`Task "${task.title}" -> taskUuid "${depUuid}": ${error instanceof Error ? error.message : "unknown error"}`);
            }
          }
        }

        // Inline references (Thread C): attach AFTER the task row exists so
        // targetUuid is the real DB-generated uuid — same post-insert sequencing
        // as the dependencies above. Fail-soft — a bad ref is reported in referenceErrors,
        // never aborts task creation.
        if (task.references && task.references.length > 0) {
          const refResult = await referenceArtifactService.createReferences(
            auth.companyUuid,
            "task",
            realUuid,
            task.references,
            { type: "agent", uuid: auth.actorUuid }
          );
          for (const err of refResult.errors) {
            referenceErrors.push({ task: task.title, ...err });
          }
        }
      }

      // Log activity for each created task
      for (const created of createdTasks) {
        await activityService.createActivity({
          companyUuid: auth.companyUuid,
          projectUuid,
          targetType: "task",
          targetUuid: created.uuid,
          actorType: "agent",
          actorUuid: auth.actorUuid,
          action: "created",
          value: { title: created.title, ...(proposalUuid ? { proposalUuid } : { quickTask: true, ...(ideaUuid && { ideaUuid }) }) },
        });
      }

      const result: {
        tasks: { uuid: string; title: string }[];
        warnings?: string[];
        referenceErrors?: Array<Record<string, unknown>>;
      } = { tasks: createdTasks.map(t => ({ uuid: t.uuid, title: t.title })) };

      if (warnings.length > 0) {
        result.warnings = warnings;
      }

      if (referenceErrors.length > 0) {
        result.referenceErrors = referenceErrors;
      }

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  registerPermissionedTool(
    server,
    auth,
    "task:write",
    "chorus_set_task_block",
    {
      description: "Set or replace a task's manual block, or clear it with block: null. With `pullRequest`, Chorus clears the block when that pull request is merged. Requires project Editor access.",
      inputSchema: z.object({ taskUuid: z.string(), block: taskBlockInput.nullable() }),
    },
    async ({ taskUuid, block }) => {
      try {
        const result = block === null
          ? await clearTaskBlock(auth, taskUuid)
          : await setTaskBlock(auth, taskUuid, block);
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    },
  );

  // chorus_update_task - Full-featured task editing tool (migrated from developer.ts, enhanced)
  server.registerTool(
    "chorus_update_task",
    {
      description:
        "Edit task fields, dependencies, or acceptance criteria, or change status as the assignee. Once work starts, agents without task:admin must preserve every required criterion.",
      inputSchema: z.object({
        taskUuid: z.string().describe("Task UUID"),
        status: z.enum(["in_progress", "to_verify"]).optional().describe("New status (assignee only). `in_progress` requires all dependencies resolved; `to_verify` submits for verification."),
        sessionUuid: z.string().optional().describe("Session UUID for sub-agent identification"),
        title: z.string().optional().describe("New task title"),
        description: z.string().optional().describe("New task description (supports @mentions)"),
        priority: z.enum(["low", "medium", "high"]).optional().describe("New priority"),
        storyPoints: z.number().optional().describe(`New effort estimate (${TASK_STORY_POINTS_HINT})`),
        isDeploy: z.boolean().optional().describe("Mark or unmark the task as a deployment"),
        acceptanceCriteriaItems: zArray(z.object({
          description: z.string().describe(`Criterion description (at most ${MAX_CRITERION_DESCRIPTION_LENGTH} characters, unless it repeats a longer description the task already has)`),
          required: z.boolean().optional().describe("Whether this criterion is required (default: true)"),
        }), MAX_CRITERIA_PER_WRITE).optional().describe("Replace the task's acceptance criteria with this non-empty set. Omit to leave AC unchanged; cannot be used to clear AC (empty/all-blank is rejected). Starting with in_progress, agents without task:admin must retain every required criterion with the same description and required flag. Replacing discards any prior dev/admin verification marks on the old criteria."),
        addDependsOn: zArray(z.string()).optional().describe("Task UUIDs to add as dependencies (incremental)"),
        removeDependsOn: zArray(z.string()).optional().describe("Task UUIDs to remove from dependencies (incremental)"),
        ideaUuid: z.string().nullable().optional().describe("Quick Tasks only: link to an Idea (same project, not a theme); null clears the link"),
        taskSetUuid: z.string().optional().describe("Move the task to this set of its proposal (`taskSets[]` of chorus_get_proposal). Only the agent that the idea is assigned to can, and only before work on the task has started. Not together with status."),
      }),
    },
    async ({ taskUuid, status, sessionUuid, title, description, priority, storyPoints, isDeploy, acceptanceCriteriaItems, addDependsOn, removeDependsOn, ideaUuid, taskSetUuid }) => {
      const task = await taskService.getTaskByUuid(auth.companyUuid, taskUuid);
      if (!task) {
        return { content: [{ type: "text", text: "Task not found" }], isError: true };
      }

      // If acceptance criteria are supplied, they must be non-empty — the field
      // replaces existing AC and cannot be used to clear them. Validate before
      // any mutation so a bad AC payload rejects the whole call cleanly.
      if (acceptanceCriteriaItems !== undefined && !hasNonEmptyAcceptanceCriteria(acceptanceCriteriaItems)) {
        return {
          content: [{ type: "text", text: ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE }],
          isError: true,
        };
      }
      if (acceptanceCriteriaItems !== undefined) {
        try {
          await taskService.assertReplacementCriteria(auth.companyUuid, task.uuid, acceptanceCriteriaItems);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
      }

      // Status update requires assignee check. The shared helper also passes an
      // `agent_instance` assignment owned by this agent.
      if (status) {
        const isAssignee = await isAssignmentOwnedByActor(auth, task.assigneeType, task.assigneeUuid);

        if (!isAssignee) {
          return { content: [{ type: "text", text: "Only the assignee can update task status" }], isError: true };
        }

        if (!taskService.isValidTaskStatusTransition(task.status, status)) {
          return {
            content: [{ type: "text", text: `Invalid status transition: ${task.status} -> ${status}` }],
            isError: true,
          };
        }
      }

      // The set changes first and on its own: a refusal changes nothing, and the task then starts or waits with its new set.
      let taskSet: Awaited<ReturnType<typeof moveTaskToSet>> | undefined;
      if (taskSetUuid !== undefined) {
        if (status) {
          return { content: [{ type: "text", text: "Change the set in a call of its own, without status" }], isError: true };
        }
        try {
          taskSet = await moveTaskToSet(auth, task.uuid, taskSetUuid);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return setRefusal(error);
        }
      }

      // Build update data for taskService.updateTask
      const updateData: taskService.TaskUpdateParams = {};
      if (status) updateData.status = status;
      if (title !== undefined) updateData.title = title;
      if (description !== undefined) updateData.description = description;
      if (priority !== undefined) updateData.priority = priority;
      if (storyPoints !== undefined) updateData.storyPoints = storyPoints;
      if (isDeploy !== undefined) updateData.isDeploy = isDeploy;
      if (ideaUuid !== undefined) updateData.ideaUuid = ideaUuid || null;

      const hasFieldUpdates = Object.keys(updateData).length > 0;
      const acReplaced = acceptanceCriteriaItems !== undefined;

      // Saved in one transaction, before dependencies and activities: a refusal changes nothing.
      // New criteria start without dev or admin marks.
      let updatedStatus = task.status;
      let reopenNotice: string | undefined;
      if (hasFieldUpdates || acReplaced) {
        try {
          const updated = await taskService.updateTask(task.uuid, updateData, {
            actorType: auth.type,
            actorUuid: auth.actorUuid,
            auth,
          }, task.status, { criteria: acceptanceCriteriaItems });
          updatedStatus = updated.status;
          if (updated.needsAssignee) reopenNotice = taskReopenMessage(updated.openItemsPreserved);
        } catch (error) {
          if (error instanceof TaskStartBlockedError) {
            const blockerLines = error.blockers.map((b, i) => {
              if (isHiddenTaskLink(b)) return `${i + 1}. A task in a project you can't access`;
              const assigneeStr = b.assignee
                ? `${b.assignee.name} [${b.assignee.type}]`
                : "none";
              const sessionStr = b.sessionCheckin
                ? `session: ${b.sessionCheckin.sessionName}`
                : "no active session";
              return `${i + 1}. "${b.title}" (status: ${b.status}, assignee: ${assigneeStr}, ${sessionStr})`;
            });
            const msg = [
              error.block ? "Cannot move to in_progress: this task is blocked."
                : `Cannot move to in_progress: ${error.blockers.length} dependencies not resolved.`,
              ...(error.block ? [
                `Reason: ${error.block.reason}`,
                `Waiting on: ${error.block.waitingOn?.name ?? (error.block.waitingOnUnavailable ? "recipient unavailable" : "none")}`,
                `End time: ${error.block.until ?? "none"}`,
                ...(error.block.pullRequest ? [`Pull request: ${error.block.pullRequest.url} (${error.block.pullRequest.status ?? "status unknown"})`] : []),
              ] : []),
              ...(blockerLines.length ? ["", "Blockers:", ...blockerLines] : []),
              "",
              "Tip: Use chorus_get_unblocked_tasks to find tasks you can start now.",
            ].join("\n");
            return { content: [{ type: "text", text: msg }], isError: true };
          }
          if (error instanceof TaskSetWaitingError) return setRefusal(error);
          // Idea-link validation (task.service assertValidTaskIdeaLink) or a task that changed
          // since this call read it → isError.
          if (error instanceof ApiError && !(error instanceof OpenQuestionRoundError)) {
            // The set was saved on its own before this.
            const moved = taskSet?.moved ? ` The task was moved to set ${taskSet.to.position} "${taskSet.to.title}" before this; the other changes of this call were not saved.` : "";
            return { content: [{ type: "text", text: `${error.message}${moved}` }], isError: true };
          }
          throw error;
        }
      }

      const warnings: string[] = [];
      // A task save may have committed. Session metadata must not stop the rest of the update.
      let activitySession: { sessionUuid: string; sessionName: string } | undefined;
      if (sessionUuid) {
        try {
          const session = await sessionService.getSession(auth.companyUuid, sessionUuid, { uuid: auth.actorUuid });
          if (session && session.agentUuid === auth.actorUuid) {
            activitySession = { sessionUuid, sessionName: session.name };
            await sessionService.heartbeatSession(auth.companyUuid, sessionUuid);
          }
        } catch (error) {
          logger.warn({ err: error, taskUuid: task.uuid }, "Failed to refresh task update session");
          warnings.push("Could not refresh task update session.");
        }
      }

      // Add dependencies
      if (addDependsOn) {
        for (const depUuid of addDependsOn) {
          try {
            await taskService.addTaskDependency(auth.companyUuid, task.uuid, depUuid);
          } catch (error) {
            warnings.push(`addDependsOn "${depUuid}": ${error instanceof Error ? error.message : "unknown error"}`);
          }
        }
      }

      // Remove dependencies
      if (removeDependsOn) {
        for (const depUuid of removeDependsOn) {
          try {
            await taskService.removeTaskDependency(auth.companyUuid, task.uuid, depUuid);
          } catch (error) {
            warnings.push(`removeDependsOn "${depUuid}": ${error instanceof Error ? error.message : "unknown error"}`);
          }
        }
      }

      // Log activity — merge all changes into a single record
      const activityValue: Record<string, unknown> = {};
      if (status) activityValue.status = updatedStatus;
      if (title !== undefined) activityValue.title = title;
      if (description !== undefined) activityValue.descriptionUpdated = true;
      if (priority !== undefined) activityValue.priority = priority;
      if (storyPoints !== undefined) activityValue.storyPoints = storyPoints;
      if (isDeploy !== undefined) activityValue.isDeploy = isDeploy;
      if (ideaUuid !== undefined) activityValue.ideaUuid = ideaUuid || null;
      if (acReplaced) activityValue.acceptanceCriteriaReplaced = true;
      if (addDependsOn) activityValue.addedDependencies = addDependsOn.length;
      if (removeDependsOn) activityValue.removedDependencies = removeDependsOn.length;

      const hasAnyChange = status || hasFieldUpdates || acReplaced || addDependsOn || removeDependsOn;
      if (hasAnyChange) {
        await activityService.createActivity({
          companyUuid: auth.companyUuid,
          projectUuid: task.projectUuid,
          targetType: "task",
          targetUuid: task.uuid,
          actorType: "agent",
          actorUuid: auth.actorUuid,
          action: status ? "status_changed" : "updated",
          value: activityValue,
          ...activitySession,
        });
      }

      const result: Record<string, unknown> = { uuid: task.uuid, status: updatedStatus };
      if (taskSet) result.taskSet = taskSet;
      if (isDeploy !== undefined) result.isDeploy = isDeploy;
      if (reopenNotice) warnings.push(reopenNotice);
      if (warnings.length > 0) result.warnings = warnings;

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  // chorus_create_report - Author an idea-completion summary Document.
  //
  // Public-namespaced (no pm_ prefix) but gated on document:write — see
  // add-idea-completion-report Tech Design §"MCP tool contract" and
  // spec delta `mcp-tool-surface`. The tool name encodes type="report"; the
  // service writes that label unconditionally so agents cannot mislabel reports.
  // The body is preserved byte-faithfully (modulo the Document.content write
  // path's existing trailing-newline normalization).
  registerPermissionedTool(
    server,
    auth,
    "document:write",
    "chorus_create_report",
    {
      description:
        "Persist an idea-completion summary as a Document (type=\"report\") under the given Proposal, once every Task in the Proposal is complete. Keep it short — a summary, not a write-up.",
      inputSchema: z.object({
        proposalUuid: z.string().uuid().describe("Proposal UUID whose tasks have all reached a terminal state"),
        title: z.string().min(1).max(200).describe("Report title (e.g. 'Idea X — completion report')"),
        content: z.string().min(1).describe(
          "Markdown body. MUST use these three top-level headers verbatim, in this order:\n" +
          "## Summary — 1-3 sentences on what shipped (plain prose, no bullets).\n" +
          "## Decisions — terse bullets: the key calls made during elaboration / proposal review and why this option not the alternative; skip trivial ones.\n" +
          "## Follow-ups — what's still open (link a new Idea / blog / doc-update if tracked elsewhere); write \"None\" if there are none.\n" +
          "Section bodies are free-form Markdown (links and inline code fine); the three headers are the contract."
        ),
        force: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Default false. When false, calls against a proposal that already has a report return an error and create nothing. Set force true only to deliberately add another report to the same proposal."
          ),
      }),
    },
    async ({ proposalUuid, title, content, force }) => {
      const proposal = await proposalService.getProposalByUuid(auth.companyUuid, proposalUuid);
      if (!proposal) {
        return { content: [{ type: "text", text: "Proposal not found" }], isError: true };
      }

      if (proposal.status !== "approved") {
        return {
          content: [{ type: "text", text: `Proposal status must be 'approved' to author a completion report (got '${proposal.status}')` }],
          isError: true,
        };
      }

      // Duplicate-report gate. By default a proposal carries at most one
      // type="report" Document — see spec `create-report-force`. Callers that
      // genuinely want a second report (re-author after a redo, separate-audience
      // cut) opt in via force=true.
      if (force !== true) {
        const existingReports = await documentService.listDocumentsByProposalUuids(
          auth.companyUuid,
          [proposalUuid],
          "report"
        );
        if (existingReports.length > 0) {
          return {
            content: [
              {
                type: "text",
                text: "A report already exists for this proposal. Pass force=true to add another report to the same proposal.",
              },
            ],
            isError: true,
          };
        }
      }

      const document = await documentService.createDocument({
        companyUuid: auth.companyUuid,
        projectUuid: proposal.projectUuid,
        type: "report",
        title,
        content,
        proposalUuid,
        createdByUuid: auth.actorUuid,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                documentUuid: document.uuid,
                projectUuid: proposal.projectUuid,
                version: document.version,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}
