// src/services/notification-listener.ts
// Subscribes to EventBus "activity" events and generates notifications.
// At job misses persist their notification in the transaction that records the event.

import type { AtJob } from "@/generated/prisma/client";
import { eventBus } from "@/lib/event-bus";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import * as notificationService from "./notification.service";
import type { AssignmentDeliveryState, NotificationCreateParams } from "./notification.service";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { filterRecipientsByProjectAccess } from "./project-access.service";
import logger from "@/lib/logger";
import { getIdeaTeamOrchestrators } from "./idea-team.service";
import { resolveProposalHandlerUserUuids } from "./pending-actions.service";

const nlLogger = logger.child({ module: "notification-listener" });

// Map (action, targetType) → notification type
// The activity action names from MCP tools are bare (e.g., "assigned", "submitted")
// while notification types are prefixed (e.g., "task_assigned").
function resolveNotificationType(action: string, targetType: string): string | null {
  const key = `${targetType}:${action}`;
  const mapping: Record<string, string> = {
    "task:assigned": "task_assigned",
    "task:status_changed": "task_status_changed",
    "task:submitted": "task_submitted_for_verify",
    "task:verified": "task_verified",
    "task:reopened": "task_reopened",
    // An in-progress task changed hands or went back to open: tells the previous owner. Neither is a wake,
    // and neither is in PREF_FIELD_MAP, because the recipient has just lost work it was doing.
    "task:handed_off": "task_handed_off",
    "task:released": "task_released",
    "idea:assigned": "idea_claimed",
    // Proposal entered review (draft → pending). Recipients are the Proposal's
    // USER handlers only (same audience as its Pending item); never agents.
    "proposal:submitted": "proposal_submitted",
    "proposal:approved": "proposal_approved",
    "proposal:rejected_to_draft": "proposal_rejected",
    // comment_added is the same regardless of target type
    "task:comment_added": "comment_added",
    "idea:comment_added": "comment_added",
    "proposal:comment_added": "comment_added",
    "document:comment_added": "comment_added",
    // elaboration events (target type is always "idea")
    "idea:elaboration_started": "elaboration_requested",
    "idea:elaboration_answered": "elaboration_answered",
    // Human verified the elaboration → wake the Idea's assigned daemon agent to
    // write the proposal. Recipient is the agent (resolved in resolveRecipients);
    // deliberately NOT in PREF_FIELD_MAP so the agent wake is never preference-gated.
    "idea:elaboration_verified": "elaboration_verified",
    // Human clicked Start Development → wake the Idea's assigned daemon agent to
    // claim and execute ALL remaining tasks. Same agent-only wake shape as
    // elaboration_verified; deliberately NOT in PREF_FIELD_MAP so the agent wake
    // is never preference-gated.
    "idea:start_development": "start_development",
    // Human clicked Yolo → wake the Idea's assigned daemon agent to drive the
    // WHOLE idea to done via the yolo skill. Same agent-only wake shape as
    // start_development; deliberately NOT in PREF_FIELD_MAP so the agent wake is
    // never preference-gated.
    "idea:yolo_requested": "yolo_requested",
    // elaboration_followup is no longer emitted (the validate/follow-up
    // mechanism was removed); mapping retained for legacy activity rows.
    "idea:elaboration_followup": "elaboration_requested",
    "idea:elaboration_resolved": "elaboration_answered",
    "idea:elaboration_skipped": "elaboration_answered",
    "idea:report_created": "report_created",
    // Generic question rounds; Idea rounds keep emitting the elaboration_* actions above.
    "task:questions_opened": "questions_requested",
    "proposal:questions_opened": "questions_requested",
    "document:questions_opened": "questions_requested",
    "task:questions_answered": "questions_answered",
    "proposal:questions_answered": "questions_answered",
    "document:questions_answered": "questions_answered",
    // The answer has no entry: answerRequest stores the agent's wake with the answer.
    "idea:approval_requested": "approval_requested",
    "task:approval_requested": "approval_requested",
    "proposal:approval_requested": "approval_requested",
    "document:approval_requested": "approval_requested",
  };
  return mapping[key] ?? null;
}

// Preference field name for each notification type
const PREF_FIELD_MAP: Record<string, keyof notificationService.NotificationPreferenceFields> = {
  task_assigned: "taskAssigned",
  task_status_changed: "taskStatusChanged",
  task_submitted_for_verify: "taskVerified",
  task_verified: "taskVerified",
  task_reopened: "taskReopened",
  proposal_submitted: "proposalSubmitted",
  proposal_approved: "proposalApproved",
  proposal_rejected: "proposalRejected",
  idea_claimed: "ideaClaimed",
  comment_added: "commentAdded",
  elaboration_requested: "elaborationRequested",
  elaboration_answered: "elaborationAnswered",
  questions_requested: "questionsRequested",
  questions_answered: "questionsAnswered",
  approval_requested: "approvalRequested",
  mentioned: "mentioned",
};

interface ActivityEvent {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  targetType: string;
  targetUuid: string;
  actorType: string;
  actorUuid: string;
  action: string;
  value?: unknown;
  sessionUuid?: string;
  sessionName?: string;
}

interface Recipient {
  type: string; // "user" | "agent" — agent_instance is always resolved to "agent"
  uuid: string;
}

// ===== Resolution helpers =====

async function resolveEntityTitle(
  targetType: string,
  targetUuid: string
): Promise<string> {
  switch (targetType) {
    case "task": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return task?.title ?? "Unknown Task";
    }
    case "idea": {
      const idea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return idea?.title ?? "Unknown Idea";
    }
    case "proposal": {
      const proposal = await prisma.proposal.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return proposal?.title ?? "Unknown Proposal";
    }
    case "document": {
      const doc = await prisma.document.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return doc?.title ?? "Unknown Document";
    }
    default:
      return "Unknown";
  }
}

async function resolveActorName(
  actorType: string,
  actorUuid: string
): Promise<string> {
  if (actorType === "user") {
    const user = await prisma.user.findUnique({
      where: { uuid: actorUuid },
      select: { name: true, email: true },
    });
    return user?.name || user?.email || "Unknown User";
  }
  if (actorType === "agent") {
    const agent = await prisma.agent.findUnique({
      where: { uuid: actorUuid },
      select: { name: true },
    });
    return agent?.name ?? "Unknown Agent";
  }
  return "Unknown";
}

async function resolveProjectName(companyUuid: string, projectUuid: string): Promise<string> {
  // Company-scoped: never resolve another tenant's project name.
  const project = await prisma.project.findFirst({
    where: { uuid: projectUuid, companyUuid },
    select: { name: true },
  });
  return project?.name ?? "Unknown Project";
}

// Resolve the owner of an agent. If the actor is a user, return the user directly.
// If the actor is an agent, return the agent's human owner (if set).
async function resolveAgentOwner(
  actorType: string,
  actorUuid: string
): Promise<Recipient | null> {
  if (actorType === "user") {
    return { type: "user", uuid: actorUuid };
  }
  if (actorType === "agent") {
    const agent = await prisma.agent.findUnique({
      where: { uuid: actorUuid },
      select: { ownerUuid: true },
    });
    if (agent?.ownerUuid) {
      return { type: "user", uuid: agent.ownerUuid };
    }
  }
  return null;
}

// Resolve an entity's polymorphic assignee into a wake/notification recipient.
// For `agent_instance` the recipient MUST be the owning AGENT, never the instance
// uuid — a daemon wake targets the agent, and the instance's assigneeUuid is an
// AgentInstance.uuid that no agent recipient would ever match. Returns null when
// the assignment is absent or an instance fails to resolve.
async function resolveAssigneeRecipient(
  companyUuid: string,
  assigneeType: string | null,
  assigneeUuid: string | null
): Promise<Recipient | null> {
  if (!assigneeType || !assigneeUuid) return null;
  if (assigneeType === "agent_instance") {
    const agentUuid = await resolveAssigneeAgentUuid(companyUuid, assigneeType, assigneeUuid);
    if (!agentUuid) return null;
    return { type: "agent", uuid: agentUuid };
  }
  return { type: assigneeType, uuid: assigneeUuid };
}

// ===== Recipient resolution per notification type =====

async function resolveRecipients(
  notificationType: string,
  targetType: string,
  targetUuid: string,
  companyUuid: string,
  actorType: string,
  actorUuid: string,
  value?: unknown
): Promise<Recipient[]> {
  switch (notificationType) {
    case "questions_requested":
    case "questions_answered": {
      const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
      if (typeof v.roundUuid !== "string") return [];
      const round = await prisma.questionRound.findFirst({
        where: { uuid: v.roundUuid, companyUuid, targetType, targetUuid },
        select: { addressees: true, createdByType: true, createdByUuid: true },
      });
      if (!round) return [];
      if (notificationType === "questions_answered") {
        return [{ type: round.createdByType, uuid: round.createdByUuid }];
      }
      const addressees = Array.isArray(round.addressees) ? (round.addressees as unknown as Recipient[]) : [];
      // Defensive: addressees are deduped at open time, but never notify the opener.
      return addressees.filter((a) => a.uuid !== round.createdByUuid);
    }

    case "approval_requested": {
      const requestUuid = approvalRequestUuidOf(value);
      if (!requestUuid) return [];
      const request = await prisma.approvalRequest.findFirst({
        where: { uuid: requestUuid, companyUuid, targetType, targetUuid },
        select: { addressees: true },
      });
      return Array.isArray(request?.addressees) ? (request.addressees as unknown as Recipient[]) : [];
    }

    case "task_assigned": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "task_status_changed": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: {
          assigneeType: true,
          assigneeUuid: true,
          createdByUuid: true,
        },
      });
      if (!task) return [];
      const recipients: Recipient[] = [];
      const assigneeRecipient = await resolveAssigneeRecipient(companyUuid, task.assigneeType, task.assigneeUuid);
      if (assigneeRecipient) {
        recipients.push(assigneeRecipient);
      }
      // Creator could be user or agent; resolve type
      const creatorType = await resolveActorType(task.createdByUuid);
      if (creatorType) {
        recipients.push({ type: creatorType, uuid: task.createdByUuid });
      }
      return recipients;
    }

    case "task_submitted_for_verify": {
      // Notify the actor's owner (human) + task creator
      const recipients: Recipient[] = [];
      const ownerRecipient = await resolveAgentOwner(actorType, actorUuid);
      if (ownerRecipient) {
        recipients.push(ownerRecipient);
      }
      // Also notify task creator
      const submittedTask = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true },
      });
      if (submittedTask) {
        const creatorType = await resolveActorType(submittedTask.createdByUuid);
        if (creatorType) {
          recipients.push({ type: creatorType, uuid: submittedTask.createdByUuid });
        }
      }
      return recipients;
    }

    case "task_verified": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "task_handed_off":
    case "task_released": {
      // The previous owner, as the activity stored it: the task no longer names it. A release of an
      // assigned task stores no previous owner, so it notifies nobody, as before.
      const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
      if (typeof v.previousAssigneeType !== "string" || typeof v.previousAssigneeUuid !== "string") return [];
      const recipient = await resolveAssigneeRecipient(companyUuid, v.previousAssigneeType, v.previousAssigneeUuid);
      return recipient ? [recipient] : [];
    }

    case "task_reopened": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "proposal_submitted": {
      // Exactly the users who see this Proposal's Pending item (source Idea
      // creator / user assigner, or the input Document's user creator). Users
      // only, so this notification can never become an agent wake.
      const handlers = await resolveProposalHandlerUserUuids(companyUuid, targetUuid);
      return handlers.map((uuid) => ({ type: "user", uuid }));
    }

    case "proposal_approved":
    case "proposal_rejected": {
      const proposal = await prisma.proposal.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true, createdByType: true },
      });
      if (proposal) {
        return [{ type: proposal.createdByType, uuid: proposal.createdByUuid }];
      }
      return [];
    }

    case "idea_claimed": {
      const idea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true, assigneeType: true, assigneeUuid: true },
      });
      if (idea) {
        const recipients: Recipient[] = [
          // Notify idea creator
          { type: "user", uuid: idea.createdByUuid },
        ];
        // Also notify the assignee (e.g., agent assigned via UI). An
        // agent_instance assignee resolves to its owning agent.
        const assigneeRecipient = await resolveAssigneeRecipient(companyUuid, idea.assigneeType, idea.assigneeUuid);
        if (assigneeRecipient) {
          recipients.push(assigneeRecipient);
        }
        return recipients;
      }
      return [];
    }

    case "elaboration_requested": {
      // Notify Idea creator (user) + actor's owner (if actor is an agent)
      const reqIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true },
      });
      if (!reqIdea) return [];
      const reqRecipients: Recipient[] = [];
      // Idea creator is always a user
      reqRecipients.push({ type: "user", uuid: reqIdea.createdByUuid });
      // Actor's owner (if actor is an agent, notify the human owner)
      const ownerRecipient = await resolveAgentOwner(actorType, actorUuid);
      if (ownerRecipient) {
        reqRecipients.push(ownerRecipient);
      }
      return reqRecipients;
    }

    case "report_created": {
      const reportIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: {
          createdByUuid: true,
          assigneeType: true,
          assigneeUuid: true,
        },
      });
      if (!reportIdea) return [];
      const reportRecipients: Recipient[] = [];

      // Creator: resolve type — Idea.createdByUuid can refer to either a user or an agent.
      const creatorType = await resolveActorType(reportIdea.createdByUuid);
      if (creatorType) {
        reportRecipients.push({ type: creatorType, uuid: reportIdea.createdByUuid });
        // If creator is an agent, also notify their human owner (if any).
        if (creatorType === "agent") {
          const creatorOwner = await resolveAgentOwner("agent", reportIdea.createdByUuid);
          if (creatorOwner) reportRecipients.push(creatorOwner);
        }
      }

      // Assignee + (if agent) their owner. An agent_instance assignee resolves to
      // its owning agent, so the wake targets the agent (never the instance uuid)
      // and the owner-notify follows from the resolved agent uuid.
      const assigneeRecipient = await resolveAssigneeRecipient(
        companyUuid,
        reportIdea.assigneeType,
        reportIdea.assigneeUuid
      );
      if (assigneeRecipient) {
        reportRecipients.push(assigneeRecipient);
        if (assigneeRecipient.type === "agent") {
          const assigneeOwner = await resolveAgentOwner("agent", assigneeRecipient.uuid);
          if (assigneeOwner) reportRecipients.push(assigneeOwner);
        }
      }

      return reportRecipients;
      // Dedup + actor-exclusion happen upstream in handleActivity.
    }

    case "elaboration_answered": {
      // Notify Idea assignee (the PM agent)
      const ansIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: {
          assigneeType: true,
          assigneeUuid: true,
          createdByUuid: true,
        },
      });
      if (!ansIdea) return [];
      const ansRecipients: Recipient[] = [];
      // For elaboration_answered from "answered" action: notify assignee (PM)
      // For elaboration_resolved/elaboration_skipped: notify idea creator
      // We distinguish based on the original action stored in the event
      // But since resolveRecipients only sees notificationType, and both map to
      // "elaboration_answered", we include both assignee and creator, then
      // the dedup + actor-exclusion in handleActivity will filter correctly.
      const ansAssignee = await resolveAssigneeRecipient(companyUuid, ansIdea.assigneeType, ansIdea.assigneeUuid);
      if (ansAssignee) {
        ansRecipients.push(ansAssignee);
      }
      ansRecipients.push({ type: "user", uuid: ansIdea.createdByUuid });
      return ansRecipients;
    }

    case "elaboration_verified":
    case "start_development":
    case "yolo_requested": {
      // Human stage-advance wakes (Verify Elaborate → write the proposal;
      // Start Development → claim and execute the remaining tasks; Yolo → drive
      // the whole idea to done via the yolo skill): wake ONLY the Idea's
      // assigned daemon agent. These are agent-only wakes: the
      // recipient list deliberately excludes the human creator (and any human),
      // so they never surface in a human's notification bell. If the Idea has
      // no assigned agent (or the assignee is a human), return [] — there is no
      // daemon to wake — which the chokepoint already treats as a no-op (no
      // silent error: the activity is still recorded, there is simply no wake
      // recipient). start_development additionally validated agent liveness at
      // the server action, so an empty result here is a rare race, not a path.
      const verifiedIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      // Resolve the assignee to its agent: an agent_instance idea wakes its owning
      // agent (never the instance uuid). A human assignee resolves to a user
      // recipient — filtered out below so the agent-only wake invariant holds.
      const verifiedRecipient = await resolveAssigneeRecipient(
        companyUuid,
        verifiedIdea?.assigneeType ?? null,
        verifiedIdea?.assigneeUuid ?? null
      );
      if (verifiedRecipient && verifiedRecipient.type === "agent") {
        return [verifiedRecipient];
      }
      return [];
    }

    case "comment_added": {
      // Notify entity assignee + creator, but EXCLUDE the comment author
      const recipients: Recipient[] = [];

      if (targetType === "task") {
        const task = await prisma.task.findUnique({
          where: { uuid: targetUuid },
          select: {
            assigneeType: true,
            assigneeUuid: true,
            createdByUuid: true,
          },
        });
        if (task) {
          const taskAssignee = await resolveAssigneeRecipient(companyUuid, task.assigneeType, task.assigneeUuid);
          if (taskAssignee) {
            recipients.push(taskAssignee);
          }
          const creatorType = await resolveActorType(task.createdByUuid);
          if (creatorType) {
            recipients.push({ type: creatorType, uuid: task.createdByUuid });
          }
        }
      } else if (targetType === "idea") {
        const idea = await prisma.idea.findUnique({
          where: { uuid: targetUuid },
          select: {
            assigneeType: true,
            assigneeUuid: true,
            createdByUuid: true,
          },
        });
        if (idea) {
          const ideaAssignee = await resolveAssigneeRecipient(companyUuid, idea.assigneeType, idea.assigneeUuid);
          if (ideaAssignee) {
            recipients.push(ideaAssignee);
          }
          recipients.push({ type: "user", uuid: idea.createdByUuid });
        }
      } else if (targetType === "proposal") {
        const proposal = await prisma.proposal.findUnique({
          where: { uuid: targetUuid },
          select: { createdByUuid: true, createdByType: true },
        });
        if (proposal) {
          recipients.push({ type: proposal.createdByType, uuid: proposal.createdByUuid });
        }
      } else if (targetType === "document") {
        const doc = await prisma.document.findUnique({
          where: { uuid: targetUuid },
          select: { createdByUuid: true },
        });
        if (doc) {
          const creatorType = await resolveActorType(doc.createdByUuid);
          if (creatorType) {
            recipients.push({ type: creatorType, uuid: doc.createdByUuid });
          }
        }
      }

      // Exclude comment author from recipients
      return recipients.filter((r) => r.uuid !== actorUuid);
    }

    default:
      return [];
  }
}

// Helper to determine if a UUID belongs to a user or agent
async function resolveActorType(uuid: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { uuid },
    select: { uuid: true },
  });
  if (user) return "user";

  const agent = await prisma.agent.findUnique({
    where: { uuid },
    select: { uuid: true },
  });
  if (agent) return "agent";

  return null;
}

function approvalRequestUuidOf(value: unknown): string | undefined {
  const uuid = (value as { requestUuid?: unknown } | null | undefined)?.requestUuid;
  return typeof uuid === "string" ? uuid : undefined;
}

const reasonSuffix = (reason: unknown) => (typeof reason === "string" && reason.trim() ? ` Reason: ${reason.trim()}` : "");

// Build a human-readable message for the notification
function buildMessage(
  notificationType: string,
  actorName: string,
  entityTitle: string,
  value?: unknown,
  targetType?: string
): string {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  switch (notificationType) {
    case "task_assigned":
      return `${actorName} assigned you to task "${entityTitle}"`;
    case "task_status_changed":
      return `${actorName} changed the status of task "${entityTitle}"`;
    case "task_submitted_for_verify":
      return `${actorName} submitted task "${entityTitle}" for verification`;
    case "task_verified":
      return `Task "${entityTitle}" has been verified`;
    case "task_reopened":
      return `Task "${entityTitle}" has been reopened`;
    case "task_handed_off": {
      const to = typeof v.assigneeName === "string" && v.assigneeName ? ` to ${v.assigneeName}` : "";
      return `${actorName} handed task "${entityTitle}" over${to}. It is no longer yours.${reasonSuffix(v.reason)}`;
    }
    case "task_released":
      return `${actorName} released task "${entityTitle}". It is open again and no longer yours.${reasonSuffix(v.reason)}`;
    case "proposal_submitted":
      return `${actorName} submitted proposal "${entityTitle}" for review`;
    case "proposal_approved": {
      const approveNote = typeof v.reviewNote === "string" ? v.reviewNote.trim() : "";
      return approveNote
        ? `Proposal "${entityTitle}" has been approved. Note: ${approveNote}`
        : `Proposal "${entityTitle}" has been approved`;
    }
    case "proposal_rejected": {
      const note = typeof v.reviewNote === "string" ? v.reviewNote.trim() : "";
      return note
        ? `Proposal "${entityTitle}" has been rejected. Reason: ${note}`
        : `Proposal "${entityTitle}" has been rejected`;
    }
    case "idea_claimed":
      return `${actorName} claimed idea "${entityTitle}"`;
    case "comment_added":
      return `${actorName} commented on "${entityTitle}"`;
    case "elaboration_requested":
      return `${actorName} requested elaboration on idea "${entityTitle}"`;
    case "elaboration_answered":
      return `${actorName} answered elaboration questions for idea "${entityTitle}"`;
    case "elaboration_verified":
      return `${actorName} verified elaboration for idea "${entityTitle}" — write the proposal`;
    case "start_development":
      return `${actorName} started development for idea "${entityTitle}" — claim and execute the remaining tasks`;
    case "yolo_requested":
      return `${actorName} requested a Yolo run for idea "${entityTitle}" — drive it to done via the yolo skill`;
    case "report_created":
      return `${actorName} generated a new report on idea "${entityTitle}"`;
    case "questions_requested":
      return `${actorName} asked questions on ${targetType} "${entityTitle}" (round ${String(v.roundNumber)}, roundUuid ${String(v.roundUuid)})`;
    case "questions_answered":
      return `${actorName} answered your questions on ${targetType} "${entityTitle}" (round ${String(v.roundNumber)}, roundUuid ${String(v.roundUuid)})`;
    case "approval_requested":
      return `${actorName} asks for your decision on ${targetType} "${entityTitle}": ${String(v.question)}`;
    default:
      return `${actorName} performed an action on "${entityTitle}"`;
  }
}

// ===== Idea Team lifecycle handoff =====

const TEAM_HANDOFF_LABELS: Record<string, string> = {
  "proposal:submitted": "a proposal was submitted for review",
  "proposal:approved": "a proposal was approved; assign development",
  "task:submitted": "a task was submitted for verification",
  "last_task_submitted": "also start the whole-Idea code review via chorus_recommend_team_agent({ideaUuid, role:'review'}) without a taskUuid or proposalUuid target",
};

// The Yolo rule for UI proposals. The yolo, orchestrate and review skills carry the same sentence.
const TEAM_HANDOFF_DESIGN_GATE =
  "In a project that requires a design, a person approves a proposal that includes UI, even under YOLO; never try to waive a design.";

async function ideaSourceProposalUuids(companyUuid: string, ideaUuid: string): Promise<string[]> {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] } },
    select: { uuid: true },
  });
  const uuids = new Set(proposals.map((proposal) => proposal.uuid));
  let pending = [...uuids];
  // Document-input proposals inherit their source Ideas, including review fix tasks.
  while (pending.length) {
    const documents = await prisma.document.findMany({
      where: { companyUuid, proposalUuid: { in: pending } }, select: { uuid: true },
    });
    if (!documents.length) break;
    const descendants = await prisma.proposal.findMany({
      where: { companyUuid, inputType: "document", OR: documents.map((document) => ({ inputUuids: { array_contains: [document.uuid] } })) },
      select: { uuid: true },
    });
    pending = descendants.filter((proposal) => !uuids.has(proposal.uuid)).map((proposal) => proposal.uuid);
    for (const uuid of pending) uuids.add(uuid);
  }
  return [...uuids];
}

/**
 * Wake the orchestrator (current assignee) of every Team-managed Idea behind this
 * event. Delivered as a `mentioned` notification so every daemon client (CLI,
 * OpenClaw, Hermes) wakes with its existing mention handling — no new client action.
 * Stale recipients are harmless: every gated action re-checks the current assignee.
 */
export async function notifyIdeaTeamHandoff(event: ActivityEvent): Promise<void> {
  const key = `${event.targetType}:${event.action}`;
  const value = (typeof event.value === "object" && event.value !== null ? event.value : {}) as Record<string, unknown>;
  const label = TEAM_HANDOFF_LABELS[key]
    ?? (key === "task:status_changed" && (value.status === "to_verify" || value.to === "to_verify") ? TEAM_HANDOFF_LABELS["task:submitted"] : null);
  if (!label) return;
  try {
    const orchestrators = (await getIdeaTeamOrchestrators(event.companyUuid, event.targetType, event.targetUuid))
      .filter((entry) => !(event.actorType === "agent" && entry.agentUuid === event.actorUuid));
    const agentUuids = [...new Set(orchestrators.map((entry) => entry.agentUuid))];
    if (!agentUuids.length) return;
    const [entityTitle, actorName, projectName] = await Promise.all([
      resolveEntityTitle(event.targetType, event.targetUuid),
      resolveActorName(event.actorType, event.actorUuid),
      resolveProjectName(event.companyUuid, event.projectUuid),
    ]);
    const recipients = await filterRecipientsByProjectAccess(event.companyUuid, event.projectUuid, agentUuids.map((uuid) => ({ type: "agent", uuid })));
    if (!recipients.length) return;
    // Design tasks come before the build, so they neither trigger nor hold up the whole-Idea review.
    const isDesignTask = event.targetType === "task" && Boolean((await prisma.task.findFirst({
      where: { companyUuid: event.companyUuid, uuid: event.targetUuid }, select: { isDesign: true },
    }))?.isDesign);
    let reviewGuidance = "";
    if (key === "proposal:submitted") {
      reviewGuidance = ` Route the proposal review via chorus_recommend_team_agent({ideaUuid, role:'review', proposalUuid:'${event.targetUuid}'}). ` +
        `A human approves; only under human-requested YOLO for this Idea may you approve after a current-round PASS or PASS WITH NOTES VERDICT. ` +
        TEAM_HANDOFF_DESIGN_GATE;
    } else if (event.targetType === "task") {
      reviewGuidance = ` Route the task review via chorus_recommend_team_agent({ideaUuid, role:'review', taskUuid:'${event.targetUuid}'}); ` +
        `verify only after a current-round PASS or PASS WITH NOTES VERDICT` +
        (isDesignTask ? `, and, as this is a design task, only once its proposal is approved.` : `.`);
    }
    const lastTaskIdeas = event.targetType === "task" && !isDesignTask ? (await Promise.all(orchestrators.map(async (entry) => {
      const proposalUuids = await ideaSourceProposalUuids(event.companyUuid, entry.ideaUuid);
      const remaining = await prisma.task.count({
        // Proposal tasks ∪ Quick Tasks linked directly to the Idea (task.ideaUuid).
        where: {
          companyUuid: event.companyUuid, uuid: { not: event.targetUuid }, isDesign: false, status: { notIn: ["to_verify", "done", "closed"] },
          OR: [{ proposalUuid: { in: proposalUuids } }, { ideaUuid: entry.ideaUuid }],
        },
      });
      return remaining === 0 ? entry.ideaUuid : null;
    }))).filter((uuid) => uuid !== null) : [];
    await notificationService.createBatch(recipients.map((recipient) => {
      const ideas = orchestrators.filter((entry) => entry.agentUuid === recipient.uuid).map((entry) => entry.ideaUuid);
      const lastIdeas = lastTaskIdeas.filter((ideaUuid) => ideas.includes(ideaUuid));
      return {
        companyUuid: event.companyUuid, projectUuid: event.projectUuid,
        recipientType: recipient.type, recipientUuid: recipient.uuid,
        entityType: event.targetType, entityUuid: event.targetUuid, entityTitle, projectName,
        action: "mentioned",
        sessionAnchorHint: "idea",
        message: `Idea Team handoff — ${label} by ${actorName}. You are the assignee of Team-managed Idea(s) ${ideas.join(", ")}: ` +
          `call chorus_get_idea_team_context and route the next step to the Team (product delegation, or development via chorus_recommend_team_agent + task assignment). Approval follows the normal workflow (a human, unless a human requested YOLO).` +
          reviewGuidance + (lastIdeas.length ? ` For Idea(s) ${lastIdeas.join(", ")}, ${TEAM_HANDOFF_LABELS.last_task_submitted}; run it in parallel with task reviews. Its PASS gates the completion report and PR, not individual task verification.` : ""),
        actorType: event.actorType, actorUuid: event.actorUuid, actorName,
      };
    }));
  } catch (error) {
    nlLogger.error({ err: error }, "Failed to process Idea Team handoff");
  }
}

// ===== Main listener =====

async function prepareActivityNotifications(
  event: ActivityEvent,
  notificationType: string,
): Promise<NotificationCreateParams[]> {
  // Schedule assignment activities carry the name at the time of the run.
  const scheduleName = event.actorType === "system" && notificationType === "task_assigned"
    && event.value && typeof event.value === "object" && "scheduleName" in event.value
    && typeof event.value.scheduleName === "string"
    ? event.value.scheduleName : null;
  const [entityTitle, actorName, projectName] = await Promise.all([
    resolveEntityTitle(event.targetType, event.targetUuid),
    scheduleName === null ? resolveActorName(event.actorType, event.actorUuid) : `Schedule "${scheduleName}"`,
    resolveProjectName(event.companyUuid, event.projectUuid),
  ]);

  // Resolve recipients (pass notificationType so switch cases match)
  const resolvedRecipients = await resolveRecipients(
    notificationType,
    event.targetType,
    event.targetUuid,
    event.companyUuid,
    event.actorType,
    event.actorUuid,
    event.value
  );

  // Private project access (Tech Design D4): drop recipients who cannot see the
  // event's project — users by membership, agents via their owner. Covers every
  // notification type including the comment fan-out, and therefore every daemon
  // wake born from these notifications. Order is preserved.
  const recipients = await filterRecipientsByProjectAccess(
    event.companyUuid,
    event.projectUuid,
    resolvedRecipients
  );

  if (recipients.length === 0) return [];

  // Deduplicate recipients (same type+uuid)
  const seen = new Set<string>();
  const uniqueRecipients = recipients.filter((r) => {
    const key = `${r.type}:${r.uuid}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Another instance of the opener agent may have answered; agent auth carries no instance id.
  const wakesOpenerAgent = (r: Recipient) => notificationType === "questions_answered" && r.type === "agent";

  // Don't notify the actor about their own action.
  const filteredRecipients = uniqueRecipients.filter(
    (r) => !(r.type === event.actorType && r.uuid === event.actorUuid)
      || wakesOpenerAgent(r)
  );

  if (filteredRecipients.length === 0) return [];

  // Filter by NotificationPreference
  const prefField = PREF_FIELD_MAP[notificationType];
  const eligibleRecipients: Recipient[] = [];

  for (const recipient of filteredRecipients) {
    // The opener agent's wake must not depend on its notification preferences.
    if (prefField && !wakesOpenerAgent(recipient)) {
      const prefs = await notificationService.getPreferences(
        event.companyUuid,
        recipient.type,
        recipient.uuid
      );
      if (!prefs[prefField]) continue; // Preference is disabled
    }
    eligibleRecipients.push(recipient);
  }

  if (eligibleRecipients.length === 0) return [];

  const message = buildMessage(notificationType, actorName, entityTitle, event.value, event.targetType);
  const value = event.value && typeof event.value === "object"
    ? event.value as Record<string, unknown> : {};
  return eligibleRecipients.map((recipient) => ({
    companyUuid: event.companyUuid,
    projectUuid: event.projectUuid,
    recipientType: recipient.type,
    recipientUuid: recipient.uuid,
    entityType: event.targetType,
    entityUuid: event.targetUuid,
    entityTitle,
    projectName,
    action: notificationType,
    message,
    approvalRequestUuid: approvalRequestUuidOf(value),
    actorType: event.actorType,
    actorUuid: event.actorUuid,
    actorName,
    temporaryAgentUuid: typeof value.temporaryAgentUuid === "string" ? value.temporaryAgentUuid : undefined,
    temporaryHost: typeof value.temporaryHost === "string" ? value.temporaryHost : undefined,
    temporaryRuntimeCwd: typeof value.temporaryRuntimeCwd === "string" ? value.temporaryRuntimeCwd : undefined,
    resolvedCwdAgentUuid: typeof value.resolvedCwdAgentUuid === "string" ? value.resolvedCwdAgentUuid : undefined,
    resolvedCwdSource: typeof value.resolvedCwdSource === "string" ? value.resolvedCwdSource : undefined,
    resolvedCwdHost: typeof value.resolvedCwdHost === "string" ? value.resolvedCwdHost : undefined,
    resolvedRuntimeCwd: typeof value.resolvedRuntimeCwd === "string" ? value.resolvedRuntimeCwd : undefined,
  }));
}

// The scheduler records this event and its notification atomically so a restart
// between the commit and the activity broadcast cannot lose the notification.
export async function createAtJobMissedNotificationInTx(tx: ExtendedTransactionClient, job: AtJob) {
  const { uuid, companyUuid, projectUuid, name, createdByType, createdByUuid } = job;
  const project = await tx.project.findUniqueOrThrow({
    where: { uuid: projectUuid, companyUuid }, select: { name: true },
  });
  return notificationService.createInAppNotificationInTx(tx, {
    companyUuid, projectUuid, projectName: project.name,
    recipientType: createdByType, recipientUuid: createdByUuid,
    entityType: "at_job", entityUuid: uuid, entityTitle: name,
    action: "at_job_missed", message: `At job "${name}" missed its scheduled run.`,
    actorType: "system", actorUuid: uuid, actorName: "Scheduler",
  });
}

export async function handleActivity(event: ActivityEvent): Promise<void> {
  await notifyIdeaTeamHandoff(event);
  const notificationType = resolveNotificationType(event.action, event.targetType);
  if (!notificationType) return;
  try {
    const notifications = await prepareActivityNotifications(event, notificationType);
    if (notifications.length) await notificationService.createBatch(notifications);
  } catch (error) {
    nlLogger.error({ err: error }, "Failed to process activity");
  }
}

const ASSIGNMENT_RECOVERY_INTERVAL_MS = 30_000;
const ASSIGNMENT_RECOVERY_BATCH_SIZE = 50;
let recoveringAssignments = false;
let assignmentRecoveryTimer: ReturnType<typeof setInterval> | undefined;

async function deliverTaskAssignment(activityUuid: string, recovering: boolean): Promise<void> {
  try {
    const delivery = await prisma.taskAssignmentDelivery.findUnique({
      where: { activityUuid },
      include: { activity: true },
    });
    if (!delivery || delivery.deliveredAt) return;

    const { activity, assigneeType, assigneeUuid } = delivery;
    if (activity.projectUuid === null) throw new Error("Assignment activity requires a project");
    const [notification] = await prepareActivityNotifications({
      ...activity, projectUuid: activity.projectUuid, sessionUuid: activity.sessionUuid ?? undefined, sessionName: activity.sessionName ?? undefined,
    }, "task_assigned");

    const commit = <T extends { notification: { uuid: string } }>(
      write: (tx: ExtendedTransactionClient, state: AssignmentDeliveryState) => Promise<T | null>,
      defer = false,
    ) => prisma.$transaction(async (tx) => {
      const [pending] = await tx.$queryRaw<Array<{ notificationUuid: string | null }>>`
        SELECT "notificationUuid" FROM "TaskAssignmentDelivery"
        WHERE "activityUuid" = ${activityUuid} AND "deliveredAt" IS NULL AND "nextAttemptAt" <= ${new Date()}
        FOR UPDATE SKIP LOCKED
      `;
      if (!pending) return null;

      // Recovery must not wake a newer assignee or use a superseded instance pin.
      const [assignment] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "Task"
        WHERE "uuid" = ${activity.targetUuid} AND "companyUuid" = ${activity.companyUuid}
          AND "projectUuid" = ${activity.projectUuid}
          AND "assigneeType" = ${assigneeType} AND "assigneeUuid" = ${assigneeUuid}
          AND "assignmentActivityUuid" = ${activityUuid}
        FOR UPDATE
      `;
      const mayWake = assignment?.status === "assigned";
      const result = assignment ? await write(tx, { notificationUuid: pending.notificationUuid, mayWake }) : null;
      await tx.taskAssignmentDelivery.update({
        where: { activityUuid },
        data: defer && mayWake && result
          ? { notificationUuid: result.notification.uuid, nextAttemptAt: new Date(Date.now() + ASSIGNMENT_RECOVERY_INTERVAL_MS) }
          : { deliveredAt: new Date() },
      });
      return result;
    });

    if (notification) await notificationService.createNotificationInCommit(notification, commit, recovering);
    else await commit(async () => null);
  } catch (error) {
    nlLogger.error({ err: error, activityUuid }, "Failed to deliver task assignment");
    // Move a failed row behind other due work so it cannot occupy the front of every batch.
    await prisma.taskAssignmentDelivery.updateMany({
      where: { activityUuid, deliveredAt: null },
      data: { nextAttemptAt: new Date(Date.now() + ASSIGNMENT_RECOVERY_INTERVAL_MS) },
    }).catch((err) => nlLogger.error({ err, activityUuid }, "Failed to defer task assignment retry"));
  }
}

export async function recoverTaskAssignments(): Promise<void> {
  if (recoveringAssignments) return;
  recoveringAssignments = true;
  try {
    const pending = await prisma.taskAssignmentDelivery.findMany({
      where: { deliveredAt: null, nextAttemptAt: { lte: new Date() } },
      orderBy: [{ nextAttemptAt: "asc" }, { activityUuid: "asc" }],
      take: ASSIGNMENT_RECOVERY_BATCH_SIZE,
      select: { activityUuid: true },
    });
    for (const { activityUuid } of pending) await deliverTaskAssignment(activityUuid, true);
  } catch (error) {
    nlLogger.error({ err: error }, "Failed to scan pending task assignments");
  } finally {
    recoveringAssignments = false;
  }
}

export function startTaskAssignmentRecovery(): void {
  if (assignmentRecoveryTimer) return;
  assignmentRecoveryTimer = setInterval(() => void recoverTaskAssignments(), ASSIGNMENT_RECOVERY_INTERVAL_MS);
  assignmentRecoveryTimer.unref();
  void recoverTaskAssignments();
}

const listenerState = globalThis as unknown as { __chorusNotificationListenerStarted?: boolean };

/**
 * Subscribe to "activity" events (called from src/instrumentation.ts). Idempotent across the
 * copies of this module in a production build, which share one event bus.
 */
export function startNotificationListener(): void {
  if (listenerState.__chorusNotificationListenerStarted) return;
  listenerState.__chorusNotificationListenerStarted = true;
  eventBus.on("activity", (event: ActivityEvent & { _remote?: boolean; durableAssignment?: boolean }) => {
    // Skip events relayed from other instances via Redis — the originating
    // instance already created notifications, so processing again would duplicate.
    if (event._remote) return;
    // Fire-and-forget — don't block the activity creation flow
    if (event.durableAssignment) void deliverTaskAssignment(event.uuid, false);
    else void handleActivity(event);
  });
  nlLogger.info("Subscribed to activity events");
}
