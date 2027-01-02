import { readTaskBlockNotice } from "@/lib/task-block-notice";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";
import { RESOURCES } from "@/lib/authz/types";
import type { Notification, Prisma } from "@/generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { NotificationDetails } from "@/types/notification-details";
import { createTurnAndResolveTarget, triggerForAction, type MissedWakeNote } from "@/services/notification-turn";
import { recordMissedWake, type PullRequestRef } from "@/services/missed-wake-store";
import { createWakeContext } from "@/services/daemon-wake-context";
import { notificationDeliveries, type IdeaBranchDelivery } from "@/services/task-delivery.service";
import { answerableRequestUuids } from "@/services/approval-request-target";
import {
  publishTranscriptEvent,
  resolveDirectIdeaUuid,
  type TurnView,
} from "@/services/daemon-session.service";
import {
  resolveResourceOrchestrator,
  resolveWakerSessionAnchor,
  type OrchestratorAttribution,
  type WakerSessionAnchor,
} from "@/services/orchestrator.service";
import {
  accessibleProjectUuids,
  canActorAccessProject,
  filterRecipientsByProjectAccess,
  ProjectAccessDeniedError,
} from "@/services/project-access.service";

// ===== Type Definitions =====

export interface NotificationCreateParams {
  // Optional caller-chosen notification uuid. Used by idempotent producers (the swarm
  // completion outbox) so a re-driven delivery collides on the unique uuid instead of
  // creating a second notification / wake turn. Omitted → database default.
  uuid?: string;
  companyUuid: string;
  projectUuid: string;
  recipientType: string;
  recipientUuid: string;
  entityType: string;
  entityUuid: string;
  entityTitle: string;
  projectName: string;
  action: string;
  message: string;
  actorType: string;
  actorUuid: string;
  actorName: string;
  // Free-text instruction body for a `human_instruction` wake notification (子2 UI
  // send box). Persisted as a write-once denormalized copy on the row; the canonical
  // copy lives on the created `DaemonSessionTurn.promptText`. Null for every
  // non-instruction notification.
  instructionText?: string | null;
  // The approval request this notification is about. On `approval_requested` its state drives
  // `stillPending`; on the `mentioned` wake that carries the answer it marks the wake as an answer.
  approvalRequestUuid?: string;
  /** What the text for a person names, such as a pull request. */
  details?: NotificationDetails;
  /**
   * The pull requests that a message from Chorus to an agent is about. Not stored on the notification: when the agent
   * is offline, the kept message is settled once all of those that were open are merged or closed.
   */
  pullRequests?: PullRequestRef[];
  // Pinned target daemon instance carried by a `mentioned` wake (cwd-addressable
  // instances). The mention markup encodes the owner-chosen `(host, cwd)` and
  // mention.service threads it here so the autonomous wake (notification-turn.ts)
  // routes to that instance. These are NOT persisted on the Notification row — they
  // are transport-only into the wake-turn chokepoint, which resolves them to a live
  // connection at wake time. A `task_assigned` / `idea_claimed` wake instead reads
  // its pin from the assignment itself: an `agent_instance` assignee resolves to its
  // AgentInstance, with the instance of the root idea or its own idea inherited for the same agent
  // (notification-turn.ts resolvePinnedTarget), so it does not need these fields.
  // Both undefined/null → no pin (online-first, exactly as before).
  // `pinnedHost` "" = unknown-host instance; `pinnedCwd` null = unknown-path instance.
  sessionAnchorHint?: string | null;
  pinnedHost?: string | null;
  pinnedCwd?: string | null;
  // The agent each folder was chosen for; the folder is used only for that recipient.
  temporaryAgentUuid?: string | null;
  temporaryHost?: string | null;
  temporaryRuntimeCwd?: string | null;
  resolvedCwdAgentUuid?: string | null;
  /** See WakeNotificationContext.resumeOwnSession. */
  resumeOwnSession?: boolean;
  /** Keep the root-first Idea pin order for a task unblock wake. */
  useAssignmentPinOrder?: boolean;
  resolvedCwdSource?: string | null;
  resolvedCwdHost?: string | null;
  resolvedRuntimeCwd?: string | null;
  resolvedCwdAvailability?: "ready" | "offline" | "invalid" | null;
}

export interface NotificationListParams {
  includeDelivery?: boolean;
  auth?: AuthContext;
  companyUuid: string;
  recipientType: string;
  recipientUuid: string;
  projectUuid?: string;
  readFilter?: "all" | "unread" | "read";
  archived?: boolean;
  skip?: number;
  take?: number;
}

export interface NotificationResponse {
  uuid: string;
  projectUuid: string;
  projectName: string;
  recipientType: string;
  recipientUuid: string;
  entityType: string;
  entityUuid: string;
  entityTitle: string;
  action: string;
  message: string;
  actorType: string;
  actorUuid: string;
  actorName: string;
  readAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  // Write-once denormalized copy of a `human_instruction` turn's free-text body
  // (子1 — daemon-session-conversation). Present (non-null) ONLY for an agent-recipient
  // `human_instruction` notification; null for every other action. The CANONICAL source
  // is `DaemonSessionTurn.promptText` — this copy is transport-only, so the daemon reads
  // the instruction in the `chorus_get_notifications` call it already makes (zero extra
  // fetch). Surfaced here in the read projection so the daemon's event-router can thread
  // it into the wake prompt.
  instructionText: string | null;
  // Present only when the notification is about an approval request: the request raised
  // (`approval_requested`) or the answer that wakes the asking agent (`mentioned`). The daemon
  // keeps every answer visible when it merges queued mentions, so it must not be dropped here.
  approvalRequestUuid?: string;
  /** What the text for a person names. Present only on notifications about a pull request. */
  details?: NotificationDetails;
  // Derived, not stored. Present ONLY on `list` results for an agent, on a wake for a task it has, or for an idea it has on
  // `start_development` and `yolo_requested`, when that work goes to the idea's branch. A review request has none.
  // The value is read when the list is built, so it can be newer than the one in the stored wake context.
  delivery?: IdeaBranchDelivery;
  orchestrator: OrchestratorAttribution | null;
  // Derived, NON-persisted waker-session anchor (wake-carry-waker-session-anchor, T1). Present
  // (non-null) ONLY for an agent-caused wake on an idea/task-anchored resource whose waking
  // agent has a live, ONLINE-origin session for that idea — it tells a woken peer that replying
  // on this resource reaches the waker's existing live session. A SIBLING of `orchestrator`
  // (actor-scoped vs assignment-scoped): either, both, or neither may be present, and they may
  // name different agents. Null for user-actor wakes, an offline/missing waker session, and
  // proposal/document-addressed wakes (no idea/task key). Derived at read time from existing
  // session + connection state — no schema column, no write.
  wakerSession: WakerSessionAnchor | null;
  // Derived, NON-persisted staleness flag (add-pending-actions-view D8). Present ONLY on
  // `list` results for wait-type actions (see WAIT_ACTION_SOURCES): true while the source
  // resource is still in its waiting status, false once it has moved on (or was deleted).
  // Absent for every other action. Read state is never touched by this computation.
  stillPending?: boolean;
}

// The settings an owner can switch on and off. Every other column of a preferences row is
// set by the server.
export const NOTIFICATION_PREFERENCE_KEYS = [
  "taskAssigned",
  "taskStatusChanged",
  "taskVerified",
  "taskReopened",
  "proposalSubmitted",
  "proposalApproved",
  "proposalRejected",
  "ideaClaimed",
  "commentAdded",
  "elaborationRequested",
  "elaborationAnswered",
  "questionsRequested",
  "questionsAnswered",
  "approvalRequested",
  "mentioned",
  "pullRequests",
  "pendingDigest",
] as const;

export type NotificationPreferenceKey = (typeof NOTIFICATION_PREFERENCE_KEYS)[number];

export type NotificationPreferenceFields = Partial<Record<NotificationPreferenceKey, boolean>>;

export type NotificationPreferenceResponse = {
  uuid: string;
  ownerType: string;
  ownerUuid: string;
} & Record<NotificationPreferenceKey, boolean>;

// ===== Internal Helper Functions =====

type RawNotification = {
  companyUuid: string;
  uuid: string;
  projectUuid: string;
  projectName: string;
  recipientType: string;
  recipientUuid: string;
  entityType: string;
  entityUuid: string;
  entityTitle: string;
  action: string;
  message: string;
  actorType: string;
  actorUuid: string;
  actorName: string;
  readAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  instructionText?: string | null;
  approvalRequestUuid?: string | null;
  details?: Prisma.JsonValue;
};

function notificationResourceKey(n: RawNotification): string | null {
  if (n.entityType !== "idea" && n.entityType !== "task") return null;
  return `${n.companyUuid}:${n.entityType}:${n.entityUuid}`;
}

async function formatNotifications(
  notifications: RawNotification[],
): Promise<NotificationResponse[]> {
  const resources = new Map<
    string,
    { companyUuid: string; entityType: "idea" | "task"; entityUuid: string }
  >();
  for (const notification of notifications) {
    const key = notificationResourceKey(notification);
    if (key && !resources.has(key)) {
      resources.set(key, {
        companyUuid: notification.companyUuid,
        entityType: notification.entityType as "idea" | "task",
        entityUuid: notification.entityUuid,
      });
    }
  }

  const orchestrators = new Map<string, OrchestratorAttribution | null>();
  await Promise.all(
    [...resources.entries()].map(async ([key, resource]) => {
      orchestrators.set(
        key,
        await resolveResourceOrchestrator(
          resource.companyUuid,
          resource.entityType,
          resource.entityUuid,
        ),
      );
    }),
  );

  // ===== Waker-session anchor (wake-carry-waker-session-anchor, T1) =====
  // For an AGENT-caused wake on an idea/task-anchored resource, resolve the waking agent's
  // live session anchor so the woken peer can be told where a reply lands. The waker is the
  // notification's actor (`actorUuid`). Two idea anchors:
  //   - idea entity  → the idea itself (`entityUuid`, no lookup, no traversal).
  //   - task entity  → the task's DIRECT containing idea. A linked Quick Task carries it
  //                    in `ideaUuid`; a proposal task links via `proposalUuid` →
  //                    Proposal.inputUuids[0]. `resolveDirectIdeaUuid` (the shallow canonical
  //                    primitive) reads exactly that — task.ideaUuid, else task → proposal →
  //                    inputUuids[0] — and NEVER hops a `parentUuid`,
  //                    honoring the AC's no-ancestry-climb rule. It is the SAME primitive that
  //                    keys the idea-anchored `DaemonSession` (`sessionId === directIdeaUuid`,
  //                    via notification-turn), so the anchor lookup matches a real session by
  //                    construction — same source, no parent/container/root idea ever read.
  // User-actor wakes and proposal/document-addressed wakes never qualify.

  // (a) Batch-resolve the direct idea for each distinct agent-caused TASK wake (one resolve
  //     per distinct task; the direct idea node, never the ancestry root).
  const wakerTasks = new Map<string, { companyUuid: string; taskUuid: string }>();
  for (const n of notifications) {
    if (n.actorType === "agent" && n.actorUuid && n.entityType === "task") {
      const key = `${n.companyUuid}:${n.entityUuid}`;
      if (!wakerTasks.has(key)) {
        wakerTasks.set(key, { companyUuid: n.companyUuid, taskUuid: n.entityUuid });
      }
    }
  }
  const taskIdeaUuids = new Map<string, string | null>();
  await Promise.all(
    [...wakerTasks.entries()].map(async ([key, { companyUuid, taskUuid }]) => {
      taskIdeaUuids.set(
        key,
        await resolveDirectIdeaUuid(companyUuid, "task", taskUuid),
      );
    }),
  );

  // (b) Per-notification anchor key `(companyUuid, agentUuid, ideaUuid)`, or null when the
  //     notification does not qualify. Computed once and reused for both the batch-resolve
  //     target set and the final projection.
  const wakerKeys = notifications.map((n) => {
    if (n.actorType !== "agent" || !n.actorUuid) return null;
    let ideaUuid: string | null = null;
    if (n.entityType === "idea") {
      ideaUuid = n.entityUuid;
    } else if (n.entityType === "task") {
      ideaUuid = taskIdeaUuids.get(`${n.companyUuid}:${n.entityUuid}`) ?? null;
    }
    if (!ideaUuid) return null;
    return {
      key: `${n.companyUuid}:${n.actorUuid}:${ideaUuid}`,
      companyUuid: n.companyUuid,
      agentUuid: n.actorUuid,
      ideaUuid,
    };
  });

  // (c) Batch-resolve distinct `(agentUuid, ideaUuid)` pairs in parallel, mirroring the
  //     orchestrator map — at most one session + one connection lookup per distinct pair.
  const wakerResolveTargets = new Map<
    string,
    { companyUuid: string; agentUuid: string; ideaUuid: string }
  >();
  for (const parts of wakerKeys) {
    if (parts && !wakerResolveTargets.has(parts.key)) {
      wakerResolveTargets.set(parts.key, {
        companyUuid: parts.companyUuid,
        agentUuid: parts.agentUuid,
        ideaUuid: parts.ideaUuid,
      });
    }
  }
  const wakerAnchors = new Map<string, WakerSessionAnchor | null>();
  await Promise.all(
    [...wakerResolveTargets.entries()].map(async ([key, target]) => {
      wakerAnchors.set(
        key,
        await resolveWakerSessionAnchor(
          target.companyUuid,
          target.agentUuid,
          target.ideaUuid,
        ),
      );
    }),
  );

  return notifications.map((notification, index) => {
    const key = notificationResourceKey(notification);
    const wakerParts = wakerKeys[index];
    return formatNotification(
      notification,
      key ? orchestrators.get(key) ?? null : null,
      wakerParts ? wakerAnchors.get(wakerParts.key) ?? null : null,
    );
  });
}

function formatNotification(
  n: RawNotification,
  orchestrator: OrchestratorAttribution | null,
  wakerSession: WakerSessionAnchor | null,
): NotificationResponse {
  return {
    uuid: n.uuid,
    projectUuid: n.projectUuid,
    projectName: n.projectName,
    recipientType: n.recipientType,
    recipientUuid: n.recipientUuid,
    entityType: n.entityType,
    entityUuid: n.entityUuid,
    entityTitle: n.entityTitle,
    action: n.action,
    message: n.message,
    actorType: n.actorType,
    actorUuid: n.actorUuid,
    actorName: n.actorName,
    readAt: n.readAt?.toISOString() ?? null,
    archivedAt: n.archivedAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
    // Denormalized human_instruction body (子1) — null for every non-instruction action.
    instructionText: n.instructionText ?? null,
    ...(n.approvalRequestUuid ? { approvalRequestUuid: n.approvalRequestUuid } : {}),
    ...(n.details ? { details: n.details as unknown as NotificationDetails } : {}),
    orchestrator,
    // Derived waker-session anchor (T1) — sibling of `orchestrator`, null unless the waking
    // agent has a live, online-origin session for this resource's idea.
    wakerSession,
  };
}

// ===== Project-access choke point =====

/**
 * Drop notifications whose recipient cannot see the notification's project (private
 * project access, Tech Design D4 "Notifications" / "Daemon wakes"). This is the single
 * choke point every project-scoped notification passes through (listener fan-out,
 * mentions), and since daemon wakes are born from notifications it also prevents waking
 * an outsider. Notifications with no `projectUuid` (owner-scoped human instructions) are
 * left untouched. Input order is preserved; one batched access query per project.
 */
export async function filterNotificationsByProjectAccess(
  notifications: NotificationCreateParams[]
): Promise<NotificationCreateParams[]> {
  const groups = new Map<string, NotificationCreateParams[]>();
  for (const params of notifications) {
    if (!params.projectUuid) continue;
    const key = `${params.companyUuid}\u0000${params.projectUuid}`;
    const group = groups.get(key);
    if (group) group.push(params);
    else groups.set(key, [params]);
  }
  if (groups.size === 0) return notifications;

  const allowed = new Set<NotificationCreateParams>();
  for (const group of groups.values()) {
    const { companyUuid, projectUuid } = group[0];
    const recipients = group.map((params) => ({
      type: params.recipientType,
      uuid: params.recipientUuid,
      params,
    }));
    const kept = await filterRecipientsByProjectAccess(companyUuid, projectUuid, recipients);
    for (const r of kept) allowed.add(r.params);
  }
  return notifications.filter((params) => !params.projectUuid || allowed.has(params));
}

// ===== Service Methods =====

/**
 * Request callers supply their current context. Internal fan-out/checkin callers
 * can resolve it from the recipient instead; omitting auth never bypasses access.
 */
async function recipientAuth(
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  auth?: AuthContext,
): Promise<AuthContext> {
  if (auth) {
    if (auth.companyUuid !== companyUuid || auth.type !== recipientType || auth.actorUuid !== recipientUuid) {
      throw new ProjectAccessDeniedError("Notification recipient does not match authentication");
    }
    return auth;
  }
  if (recipientType === "user") return { type: "user", companyUuid, actorUuid: recipientUuid };
  if (recipientType === "agent") {
    const agent = await prisma.agent.findFirst({
      where: { companyUuid, uuid: recipientUuid },
      select: { ownerUuid: true, roles: true, permissions: true, owner: AGENT_OWNER_ACCESS },
    });
    if (agent) {
      const context: AgentAuthContext = {
        type: "agent",
        companyUuid,
        actorUuid: recipientUuid,
        ownerUuid: agent.ownerUuid ?? undefined,
        roles: agent.roles as AgentAuthContext["roles"],
        permissions: [...computeAgentPermissions(agent)],
        agentName: "",
      };
      return context;
    }
  }
  throw new ProjectAccessDeniedError("Notification recipient not found");
}

/**
 * Filter in SQL, before skip/take and counts. Empty-project notifications are
 * owner-scoped instructions/system messages; missing nonempty projects are
 * hidden, while deleted entities in a still-visible project remain historical.
 */
async function recipientNotificationWhere(
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  auth?: AuthContext,
): Promise<Prisma.NotificationWhereInput> {
  const context = await recipientAuth(companyUuid, recipientType, recipientUuid, auth);
  const projects = await accessibleProjectUuids(context);
  let entityAccess: Prisma.NotificationWhereInput = {};
  if (context.type === "agent") {
    const permissions = (context as AgentAuthContext).permissions ?? [];
    const resources = RESOURCES.filter((resource) => permissions.includes(`${resource}:read`));
    // Comment notifications carry their target's read capability. Unknown target
    // types and deleted comments cannot prove that capability and fail closed.
    // Only resolve this recipient's comment references in visible projects. This
    // candidate query is deliberately unpaginated so the final SQL predicate can
    // filter every page/count without enumerating unrelated company comments.
    const candidates = resources.length && projects.length ? await prisma.notification.findMany({
      where: {
        companyUuid,
        recipientType,
        recipientUuid,
        projectUuid: { in: projects },
        entityType: "comment",
      },
      select: { entityUuid: true },
      distinct: ["entityUuid"],
    }) : [];
    const comments = candidates.length ? await prisma.comment.findMany({
      where: {
        companyUuid,
        uuid: { in: candidates.map((candidate) => candidate.entityUuid) },
        targetType: { in: resources },
      },
      select: { uuid: true },
    }) : [];
    entityAccess = {
      OR: [
        { entityType: { in: resources } },
        { entityType: "comment", entityUuid: { in: comments.map((comment) => comment.uuid) } },
      ],
    };
  }
  return {
    companyUuid,
    recipientType,
    recipientUuid,
    OR: [
      { projectUuid: "" },
      { projectUuid: { in: projects }, ...entityAccess },
    ],
  };
}

async function countUnread(where: Prisma.NotificationWhereInput): Promise<number> {
  return prisma.notification.count({
    where: { ...where, readAt: null, archivedAt: null },
  });
}

function notificationData(params: NotificationCreateParams) {
  return {
    ...(params.uuid ? { uuid: params.uuid } : {}),
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    recipientType: params.recipientType,
    recipientUuid: params.recipientUuid,
    entityType: params.entityType,
    entityUuid: params.entityUuid,
    entityTitle: params.entityTitle,
    projectName: params.projectName,
    action: params.action,
    message: params.message,
    actorType: params.actorType,
    actorUuid: params.actorUuid,
    actorName: params.actorName,
    instructionText: params.instructionText ?? null,
    isReviewRequest: !!params.sessionAnchorHint && parseSessionAnchor(params.sessionAnchorHint).kind === "review",
    ...(params.approvalRequestUuid ? { approvalRequestUuid: params.approvalRequestUuid } : {}),
    ...(params.details ? { details: params.details as unknown as Prisma.InputJsonObject } : {}),
  };
}

/** Holds what the wake chokepoint says about a message that woke nobody and is kept. In an object, because a callback sets it. */
function keptNote() {
  const kept: { missed: MissedWakeNote | null; note: (note: MissedWakeNote) => void } = {
    missed: null, note: (note) => { kept.missed = note; },
  };
  return kept;
}

/**
 * Keeps a message right after its notification was stored outside a transaction. The notification stands also
 * when this fails: the message is then lost as every message to an offline agent was before.
 */
async function keepMissedWake(notification: Notification, params: NotificationCreateParams, missed: MissedWakeNote | null): Promise<void> {
  if (!missed) return;
  try {
    await recordMissedWake(prisma, notification, params, missed);
  } catch (err) {
    logger.error({ err, notificationUuid: notification.uuid }, "Could not keep a message for an offline agent");
  }
}

/**
 * Create a single notification, emit its SSE event, and run the wake-turn chokepoint —
 * returning BOTH the notification and the `DaemonSessionTurn` the chokepoint created (or
 * `null` when none was created: a non-wake action, a human recipient, or no online origin).
 *
 * This is the canonical body shared by `create`. The send path (`daemon-instruction`
 * service) calls THIS variant so it receives the EXACT turn the chokepoint just created,
 * rather than reading the session's most-recent turn back by `seq desc` — which would race
 * a concurrent autonomous wake landing a higher-seq turn in the same window and mislabel the
 * response. Persisted state is unaffected either way; this only guarantees the returned turn
 * is the one this call created.
 */
export async function createReturningTurn(
  params: NotificationCreateParams
): Promise<{ notification: NotificationResponse; turn: TurnView | null }> {
  // Project-scoped notifications must target someone who can see the project; an
  // owner-scoped notification (empty projectUuid) is not project-gated.
  if (params.projectUuid) {
    const [allowed] = await filterNotificationsByProjectAccess([params]);
    if (!allowed) {
      throw new ProjectAccessDeniedError("Notification recipient cannot access this project");
    }
  }
  const notification = await prisma.notification.create({ data: notificationData(params) });

  const unreadCount = await getUnreadCount(
    params.companyUuid,
    params.recipientType,
    params.recipientUuid
  );

  // After the notification row exists, record the matching DaemonSessionTurn for a
  // wake-triggering notification destined for a daemon agent — and resolve the DIRECTED
  // target connection. This is the single chokepoint where every wake notification is
  // born, so human and autonomous wakes are handled symmetrically. The bridge is
  // failure-isolated (logs + swallows): a turn-creation/ping failure MUST NOT abort or
  // block this already-created notification.
  const kept = keptNote();
  const { turn, sessionId, targetConnectionUuid, runtimeCwd, suppressWake, wakeContext } =
    await createTurnAndResolveTarget({ ...params, wakeContext: createWakeContext(notification), onMissed: kept.note });
  await keepMissedWake(notification, params, kept.missed);

  publishNotification(params, notification.uuid, unreadCount, {
    turn, sessionId, targetConnectionUuid, runtimeCwd, suppressWake, wakeContext,
  });

  const [formatted] = await formatNotifications([notification]);
  return { notification: formatted, turn };
}

/**
 * Create a single notification and emit SSE event. Thin wrapper over
 * `createReturningTurn` for the many callers that only need the notification.
 */
export async function create(
  params: NotificationCreateParams
): Promise<NotificationResponse> {
  const { notification } = await createReturningTurn(params);
  return notification;
}

export type StoredNotification = { notification: Notification; created: boolean };
export type AssignmentDeliveryState = { notificationUuid: string | null; mayWake: boolean };
const NEW_DELIVERY: AssignmentDeliveryState = { notificationUuid: null, mayWake: true };
/** Runs `write` in the caller's transaction. Without a `state`, the notification is new and may wake. */
export type CommitNotification = <T extends StoredNotification>(
  write: (db: ExtendedTransactionClient, state?: AssignmentDeliveryState) => Promise<T | null>,
  defer?: boolean,
) => Promise<T | null>;

/**
 * Stores the notification and its wake turn inside the caller's transaction, then publishes.
 * `commit` runs exactly once, also when nobody can be woken. A throw can come after it committed.
 */
export async function createNotificationInCommit(
  params: NotificationCreateParams,
  commit: CommitNotification,
  recovering = false,
): Promise<void> {
  const delivery: { storedNotification: StoredNotification | null; attemptedWake: boolean } = {
    storedNotification: null, attemptedWake: false,
  };
  const writeNotification = async (db: ExtendedTransactionClient, { notificationUuid } = NEW_DELIVERY) => {
    const recipient = { type: params.recipientType, uuid: params.recipientUuid };
    if (!await canActorAccessProject(params.companyUuid, recipient, params.projectUuid, "viewer", db)) return null;
    const existing = notificationUuid
      ? await db.notification.findUnique({ where: { uuid: notificationUuid } })
      : null;
    if (existing) return { notification: existing, created: false };
    const notification = await db.notification.create({ data: notificationData(params) });
    return { notification, created: true };
  };

  const kept = keptNote();
  const wake = await createTurnAndResolveTarget({ ...params, onMissed: kept.note }, async (writeWake) => {
    delivery.attemptedWake = true;
    const stored = await commit(async (db, state = NEW_DELIVERY) => {
      const result = await writeNotification(db, state);
      if (!result) return null;
      if (!state.mayWake) return { ...result, wake: null };
      const wakeContext = createWakeContext(result.notification);
      if (!wakeContext) throw new Error("Missing context for notification wake");
      return { ...result, wake: await writeWake(db, wakeContext) };
    });
    if (!stored) return null;
    delivery.storedNotification = stored;
    if (!stored.wake) return null;
    publishTranscriptEvent({
      companyUuid: params.companyUuid,
      sessionUuid: stored.wake.turn.sessionUuid,
      trigger: "turn_created",
      turn: stored.wake.turn,
      messages: [],
    });
    return stored.wake;
  });

  // During recovery, an unpinned daemon may still be reconnecting to the restarted server.
  const deferred = recovering && wake.awaitingConnection;
  // Nobody could be woken. The message is kept in the same transaction, unless the caller keeps its own event
  // (deferred) or says that it must not wake (`mayWake`).
  const writeAndKeep: typeof writeNotification = async (db, state = NEW_DELIVERY) => {
    const stored = await writeNotification(db, state);
    if (stored && kept.missed && state.mayWake && !deferred) await recordMissedWake(db, stored.notification, params, kept.missed);
    return stored;
  };
  const result = delivery.attemptedWake ? delivery.storedNotification
    : await commit(writeAndKeep, deferred);
  if (!result || (!result.created && !wake.turn)) return;
  const { companyUuid, recipientType, recipientUuid } = params;
  const unreadCount = await getUnreadCount(companyUuid, recipientType, recipientUuid);
  publishNotification(params, result.notification.uuid, unreadCount, wake, !result.created);
}

// Publish only after the transaction that stores the notification commits.
export async function storeNotificationInTx(
  tx: ExtendedTransactionClient,
  params: NotificationCreateParams,
  wakeAgent: boolean,
) {
  const { companyUuid, projectUuid, recipientType, recipientUuid } = params;
  const recipient = { type: recipientType, uuid: recipientUuid };
  if (projectUuid && !await canActorAccessProject(companyUuid, recipient, projectUuid, "viewer", tx)) return;
  const notification = await tx.notification.create({ data: notificationData(params) });
  let publishDirectedWake: (() => void) | undefined;
  const wakeContext = wakeAgent ? createWakeContext(notification) : null;
  const kept = keptNote();
  const wake = wakeContext
    ? await createTurnAndResolveTarget({ ...params, onMissed: kept.note }, write => write(tx, wakeContext), publish => { publishDirectedWake = publish; })
    : { suppressWake: !wakeAgent };
  if (kept.missed) await recordMissedWake(tx, notification, params, kept.missed);
  return {
    publish: async () => {
      publishDirectedWake?.();
      if ("turn" in wake && wake.turn) {
        publishTranscriptEvent({
          companyUuid, sessionUuid: wake.turn.sessionUuid, trigger: "turn_created", turn: wake.turn, messages: [],
        });
      }
      const unreadCount = await getUnreadCount(companyUuid, recipientType, recipientUuid);
      publishNotification(params, notification.uuid, unreadCount, wake);
    },
  };
}

export function createInAppNotificationInTx(tx: ExtendedTransactionClient, params: NotificationCreateParams) {
  return storeNotificationInTx(tx, params, false);
}

type PublishedFields = Pick<NotificationCreateParams,
  "recipientType" | "recipientUuid" | "action" | "message" | "actorName" | "entityTitle" | "entityType" | "entityUuid" | "projectUuid" | "details">;

/**
 * Whether a client that looks a message up among the recipient's `limit` newest unread ones finds this one. Reads with
 * the filter and the order of `list`, which the MCP tool `chorus_get_notifications` calls.
 */
export async function isAmongNewestUnread(
  { uuid, companyUuid, recipientType, recipientUuid }: Pick<Notification, "uuid" | "companyUuid" | "recipientType" | "recipientUuid">,
  limit: number,
): Promise<boolean> {
  const where = { ...await recipientNotificationWhere(companyUuid, recipientType, recipientUuid), readAt: null };
  const newest = await prisma.notification.findMany({ where, take: limit, orderBy: { createdAt: "desc" }, select: { uuid: true } });
  return newest.some((one) => one.uuid === uuid);
}

/**
 * The live event of a stored notification whose wake was created later, for a message that found the agent offline.
 * It is what the notification would have published with that wake when it was new.
 */
export async function publishLaterWake(
  notification: Notification,
  wake: Pick<Awaited<ReturnType<typeof createTurnAndResolveTarget>>, "turn" | "sessionId" | "wakeContext" | "targetConnectionUuid" | "runtimeCwd" | "suppressWake">,
): Promise<void> {
  const { companyUuid, recipientType, recipientUuid, details } = notification;
  const unreadCount = await getUnreadCount(companyUuid, recipientType, recipientUuid);
  publishNotification(
    { ...notification, details: details ? details as unknown as NotificationDetails : undefined }, notification.uuid, unreadCount, wake,
  );
}

function publishNotification(
  params: PublishedFields,
  notificationUuid: string,
  unreadCount: number,
  wake: Partial<Awaited<ReturnType<typeof createTurnAndResolveTarget>>>,
  wakeRecoveryOnly = false,
) {
  const taskBlock = readTaskBlockNotice(params.action, params.message);
  eventBus.emit(`notification:${params.recipientType}:${params.recipientUuid}`, {
    type: "new_notification",
    ...(taskBlock && { taskBlock }),
    notificationUuid,
    ...(wake.turn ? { sessionId: wake.sessionId } : {}),
    ...(wakeRecoveryOnly ? { wakeRecoveryOnly: true } : {}),
    ...(wake.turn && wake.wakeContext ? { turnUuid: wake.turn.uuid, wakeContext: wake.wakeContext } : {}),
    unreadCount,
    action: params.action,
    actorName: params.actorName,
    entityTitle: params.entityTitle,
    entityType: params.entityType,
    entityUuid: params.entityUuid,
    projectUuid: params.projectUuid,
    ...(params.details ? { details: params.details } : {}),
    targetConnectionUuid: wake.targetConnectionUuid,
    runtimeCwd: wake.runtimeCwd,
    suppressWake: wake.suppressWake,
  });
}

/**
 * Bulk create notifications (one per recipient) and emit per-recipient events
 */
export async function createBatch(
  requested: NotificationCreateParams[]
): Promise<NotificationResponse[]> {
  return (await createBatchWithTurns(requested)).map((entry) => entry.notification);
}

/** One created notification plus the wake turn the chokepoint queued for it (or null). */
export interface BatchDelivery {
  notification: NotificationResponse;
  turnUuid: string | null;
  sessionId: string | null;
}

type RecordWakeInTx = (
  db: ExtendedTransactionClient,
  delivery: { turnUuid: string; sessionId: string },
) => Promise<() => void>;

/**
 * createBatch, additionally reporting each recipient's queued wake turn. Fault tolerance
 * is identical (a failed turn is logged, never thrown); callers that must confirm a wake
 * was actually queued — structured review dispatch — inspect `turnUuid`/`sessionId`.
 */
export async function createBatchWithTurns(
  requested: NotificationCreateParams[],
  persistWake?: { agentUuid: string; record: RecordWakeInTx },
): Promise<BatchDelivery[]> {
  // Silently drop recipients without access to the notification's project (no row, no
  // SSE event, no wake turn). Fan-out callers treat a dropped recipient as a no-op.
  const notifications = await filterNotificationsByProjectAccess(requested);
  if (notifications.length === 0) return [];
  // Create all notifications
  const created = await Promise.all(
    notifications.map((params) =>
      prisma.notification.create({ data: notificationData(params) })
    )
  );

  // Record a DaemonSessionTurn for each wake-triggering notification destined for a daemon
  // agent (symmetric with create()) — and resolve its DIRECTED target — BEFORE emitting the
  // SSE events, so each `new_notification` event can stamp the resolved
  // `targetConnectionUuid` (directed live delivery, fix-pinned-wake-directed-delivery; this
  // is the path mentions take, so it is where the headline @mention misroute is fixed).
  // Each attempt is failure-isolated inside the bridge: a turn-creation/ping failure logs
  // and is swallowed, never aborting the notifications that were already created.
  const wakes: Partial<Awaited<ReturnType<typeof createTurnAndResolveTarget>>>[] = [];
  for (const [index, params] of notifications.entries()) {
    const context = { ...params, wakeContext: createWakeContext(created[index]) };
    if (!persistWake || params.recipientType !== "agent" || params.recipientUuid !== persistWake.agentUuid) {
      const kept = keptNote();
      wakes.push(await createTurnAndResolveTarget({ ...context, onMissed: kept.note }));
      await keepMissedWake(created[index], params, kept.missed);
      continue;
    }
    const committed: { wake?: (typeof wakes)[number]; publish?: () => void } = {};
    try {
      const wake = await createTurnAndResolveTarget(context, async (writeWake) => {
        const receipt = await prisma.$transaction(async (tx) => {
          const stored = await writeWake(tx);
          const { sessionId } = await tx.daemonSession.findUniqueOrThrow({
            where: { uuid: stored.turn.sessionUuid },
            select: { sessionId: true },
          });
          const publish = await persistWake.record(tx, { turnUuid: stored.turn.uuid, sessionId });
          return { stored, sessionId, publish };
        });
        // A queued turn remains durable when the subsequent live-delivery check fails.
        committed.wake = { turn: receipt.stored.turn, sessionId: receipt.sessionId, suppressWake: true };
        committed.publish = receipt.publish;
        return receipt.stored;
      });
      wakes.push(wake.turn ? wake : committed.wake ?? wake);
    } catch (err) {
      logger.error({ err, companyUuid: params.companyUuid, recipientUuid: params.recipientUuid }, "Review wake dispatch failed");
      wakes.push(committed.wake ?? { suppressWake: true });
    }
    if (committed.wake?.turn) {
      const { turn } = committed.wake;
      publishTranscriptEvent({
        companyUuid: params.companyUuid, sessionUuid: turn.sessionUuid, trigger: "turn_created",
        turn, messages: [],
      });
      committed.publish?.();
    }
  }

  const emittedRecipients = new Set<string>();
  for (const [index, matchParams] of notifications.entries()) {
    const { recipientType, recipientUuid, companyUuid } = matchParams;

    let unreadCount: number;
    try {
      unreadCount = await getUnreadCount(companyUuid, recipientType, recipientUuid);
    } catch (err) {
      if (!persistWake) throw err;
      logger.warn({ err, companyUuid, recipientUuid }, "Could not publish the review notification unread count");
      continue;
    }

    const match = created[index];
    const wake = wakes[index];
    const recipientKey = `${companyUuid}:${recipientType}:${recipientUuid}`;
    const wakeRecoveryOnly = emittedRecipients.has(recipientKey);
    if (wakeRecoveryOnly && !(wake?.turn && wake.wakeContext)) continue;
    emittedRecipients.add(recipientKey);

    publishNotification(matchParams, match.uuid, unreadCount, wake, wakeRecoveryOnly);
  }

  const formatted = await formatNotifications(created).catch((err) => {
    if (!persistWake) throw err;
    logger.warn({ err }, "Could not enrich queued review notifications");
    return created.map((notification) => formatNotification(notification, null, null));
  });
  return formatted.map((notification, index) => ({
    notification,
    turnUuid: wakes[index]?.turn?.uuid ?? null,
    sessionId: wakes[index]?.turn ? wakes[index].sessionId ?? null : null,
  }));
}

// ===== Staleness (add-pending-actions-view D8) =====

/**
 * Notification actions that announce a wait on the recipient, keyed to the entity type
 * whose current status decides whether the wait is still open. These are the action
 * names the listener actually writes (`resolveNotificationType` in
 * notification-listener.ts); `proposal_submitted` goes to the Proposal's user handlers.
 */
export const WAIT_ACTION_SOURCES: Record<string, "proposal" | "task" | "idea"> = {
  proposal_submitted: "proposal",
  task_submitted_for_verify: "task",
  elaboration_requested: "idea",
};

/** Fork: `questions_requested` waits on a task / proposal / document question round. */
const QUESTION_WAIT_ACTION = "questions_requested";
const QUESTION_WAIT_ENTITY_TYPES = new Set(["task", "proposal", "document"]);

/**
 * Batch-resolve `stillPending` for the wait-type notifications in `notifications`.
 * A fixed number of queries, each scoped by companyUuid:
 *   proposal_submitted        → Proposal.status = pending
 *   task_submitted_for_verify → Task.status = to_verify
 *   elaboration_requested     → the Idea's latest QuestionRound is pending_answers
 *   questions_requested       → the task / proposal / document has a pending_answers round
 *                               opened no later than the notification (a later round on the
 *                               same target has its own notification and must not revive this one)
 *   approval_requested        → its own request is open and the item can still be answered on
 * A deleted source resolves to false. Returns notificationUuid → stillPending.
 */
export async function resolveStillPending(
  companyUuid: string,
  notifications: Array<Pick<RawNotification, "uuid" | "action" | "entityType" | "entityUuid" | "createdAt" | "approvalRequestUuid">>,
): Promise<Map<string, boolean>> {
  const wanted = { proposal: new Set<string>(), task: new Set<string>(), idea: new Set<string>(), questions: new Set<string>() };
  const waits: Array<{ uuid: string; source: Exclude<keyof typeof wanted, "questions">; entityUuid: string }> = [];
  const questionWaits: Array<{ uuid: string; entityUuid: string; createdAt: Date }> = [];
  const approvalWaits: Array<{ uuid: string; requestUuid: string }> = [];
  for (const n of notifications) {
    if (n.action === "approval_requested") {
      if (n.approvalRequestUuid) approvalWaits.push({ uuid: n.uuid, requestUuid: n.approvalRequestUuid });
      continue;
    }
    if (n.action === QUESTION_WAIT_ACTION) {
      if (!QUESTION_WAIT_ENTITY_TYPES.has(n.entityType)) continue;
      wanted.questions.add(n.entityUuid);
      questionWaits.push({ uuid: n.uuid, entityUuid: n.entityUuid, createdAt: n.createdAt });
      continue;
    }
    const source = WAIT_ACTION_SOURCES[n.action];
    if (!source || n.entityType !== source) continue;
    wanted[source].add(n.entityUuid);
    waits.push({ uuid: n.uuid, source, entityUuid: n.entityUuid });
  }
  const result = new Map<string, boolean>();
  if (waits.length === 0 && questionWaits.length === 0 && approvalWaits.length === 0) return result;

  const [proposals, tasks, rounds, openQuestionRounds, answerable] = await Promise.all([
    wanted.proposal.size
      ? prisma.proposal.findMany({
          where: { companyUuid, uuid: { in: [...wanted.proposal] }, status: "pending" },
          select: { uuid: true },
        })
      : Promise.resolve([] as Array<{ uuid: string }>),
    wanted.task.size
      ? prisma.task.findMany({
          where: { companyUuid, uuid: { in: [...wanted.task] }, status: "to_verify" },
          select: { uuid: true },
        })
      : Promise.resolve([] as Array<{ uuid: string }>),
    wanted.idea.size
      ? prisma.questionRound
          .findMany({
            where: { companyUuid, targetType: "idea", targetUuid: { in: [...wanted.idea] } },
            select: { targetUuid: true, roundNumber: true, status: true },
          })
          .then((rows) => rows.map(({ targetUuid, ...r }) => ({ ...r, ideaUuid: targetUuid })))
      : Promise.resolve([] as Array<{ ideaUuid: string; roundNumber: number; status: string }>),
    wanted.questions.size
      ? prisma.questionRound.findMany({
          where: {
            companyUuid,
            targetType: { in: [...QUESTION_WAIT_ENTITY_TYPES] },
            targetUuid: { in: [...wanted.questions] },
            status: "pending_answers",
          },
          select: { targetUuid: true, createdAt: true },
        })
      : Promise.resolve([] as Array<{ targetUuid: string; createdAt: Date }>),
    answerableRequestUuids(companyUuid, approvalWaits.map((w) => w.requestUuid)),
  ]);
  for (const wait of approvalWaits) result.set(wait.uuid, answerable.has(wait.requestUuid));

  const latestRound = new Map<string, { roundNumber: number; status: string }>();
  for (const round of rounds) {
    const current = latestRound.get(round.ideaUuid);
    if (!current || round.roundNumber > current.roundNumber) latestRound.set(round.ideaUuid, round);
  }
  const open = {
    proposal: new Set(proposals.map((p) => p.uuid)),
    task: new Set(tasks.map((t) => t.uuid)),
    idea: new Set(
      [...latestRound.entries()].filter(([, r]) => r.status === "pending_answers").map(([uuid]) => uuid),
    ),
  };
  for (const wait of waits) result.set(wait.uuid, open[wait.source].has(wait.entityUuid));

  // A notification announces the round that was open when it was written; the round
  // row is created before the listener writes the notification. Only an open round
  // created no later than the notification keeps it pending, so answering round 1 and
  // later opening round 2 on the same target leaves round 1's notification resolved.
  const earliestOpenRound = new Map<string, number>();
  for (const r of openQuestionRounds) {
    const at = r.createdAt.getTime();
    const current = earliestOpenRound.get(r.targetUuid);
    if (current === undefined || at < current) earliestOpenRound.set(r.targetUuid, at);
  }
  for (const wait of questionWaits) {
    const openedAt = earliestOpenRound.get(wait.entityUuid);
    result.set(wait.uuid, openedAt !== undefined && openedAt <= wait.createdAt.getTime());
  }
  return result;
}

/**
 * List notifications for a recipient with pagination and filters
 */
export async function list(
  params: NotificationListParams
): Promise<{ notifications: NotificationResponse[]; total: number; unreadCount: number }> {
  const { companyUuid, recipientType, recipientUuid, projectUuid, readFilter, archived } = params;
  const skip = params.skip ?? 0;
  const take = params.take ?? 20;

  const accessWhere = await recipientNotificationWhere(companyUuid, recipientType, recipientUuid, params.auth);
  const where = {
    ...accessWhere,
    ...(projectUuid && { projectUuid }),
    ...(readFilter === "unread" && { readAt: null }),
    ...(readFilter === "read" && { readAt: { not: null } }),
    ...(archived === false && { archivedAt: null }),
    ...(archived === true && { archivedAt: { not: null } }),
  };

  const [rawNotifications, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
    }),
    prisma.notification.count({ where }),
    countUnread(accessWhere),
  ]);

  const [formatted, stillPending, deliveries] = await Promise.all([
    formatNotifications(rawNotifications),
    resolveStillPending(companyUuid, rawNotifications),
    recipientType === "agent" && params.includeDelivery !== false
      ? notificationDeliveries(companyUuid, recipientUuid, rawNotifications, (action) => triggerForAction(action) !== null)
      : new Map<string, IdeaBranchDelivery>(),
  ]);

  return {
    notifications: formatted.map((n) => ({
      ...n,
      ...(stillPending.has(n.uuid) ? { stillPending: stillPending.get(n.uuid) } : {}),
      ...(deliveries.has(n.uuid) ? { delivery: deliveries.get(n.uuid) } : {}),
    })),
    total,
    unreadCount,
  };
}

/**
 * Get unread notification count for a recipient
 */
export async function getUnreadCount(
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  auth?: AuthContext,
): Promise<number> {
  return countUnread(await recipientNotificationWhere(companyUuid, recipientType, recipientUuid, auth));
}

/**
 * Mark a single notification as read
 */
export async function markRead(
  uuid: string,
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  auth?: AuthContext,
): Promise<NotificationResponse> {
  const accessWhere = await recipientNotificationWhere(companyUuid, recipientType, recipientUuid, auth);
  await prisma.notification.updateMany({
    where: {
      ...accessWhere,
      uuid,
      readAt: null,
    },
    data: { readAt: new Date() },
  });

  // Fetch the updated notification to return
  const updated = await prisma.notification.findFirst({
    where: { ...accessWhere, uuid },
  });

  if (!updated) throw new Error("Notification not found");

  // Emit count update
  const unreadCount = await countUnread(accessWhere);
  eventBus.emit(`notification:${recipientType}:${recipientUuid}`, {
    type: "count_update",
    unreadCount,
  });

  const [formatted] = await formatNotifications([updated]);
  return formatted;
}

/**
 * Mark all notifications as read for a recipient, optionally scoped to a project
 */
export async function markAllRead(
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  projectUuid?: string,
  auth?: AuthContext,
): Promise<{ count: number }> {
  const accessWhere = await recipientNotificationWhere(companyUuid, recipientType, recipientUuid, auth);
  const result = await prisma.notification.updateMany({
    where: {
      ...accessWhere,
      readAt: null,
      ...(projectUuid && { projectUuid }),
    },
    data: { readAt: new Date() },
  });

  // Emit count update
  const unreadCount = await countUnread(accessWhere);
  eventBus.emit(`notification:${recipientType}:${recipientUuid}`, {
    type: "count_update",
    unreadCount,
  });

  return { count: result.count };
}

/**
 * Archive a notification (soft-delete)
 */
export async function archive(
  uuid: string,
  companyUuid: string,
  recipientType: string,
  recipientUuid: string,
  auth?: AuthContext,
): Promise<NotificationResponse> {
  const accessWhere = await recipientNotificationWhere(companyUuid, recipientType, recipientUuid, auth);
  await prisma.notification.updateMany({
    where: {
      ...accessWhere,
      uuid,
      archivedAt: null,
    },
    data: { archivedAt: new Date() },
  });

  const updated = await prisma.notification.findFirst({
    where: { ...accessWhere, uuid },
  });

  if (!updated) throw new Error("Notification not found");

  // Emit count update (archived notifications don't count as unread)
  const unreadCount = await countUnread(accessWhere);
  eventBus.emit(`notification:${recipientType}:${recipientUuid}`, {
    type: "count_update",
    unreadCount,
  });

  const [formatted] = await formatNotifications([updated]);
  return formatted;
}

/**
 * Emit an agent_checkin SSE event to the agent's owner. No DB row created —
 * only used for real-time detection (e.g., onboarding connection test).
 */
export function emitAgentCheckin(params: {
  agentUuid: string;
  agentName: string;
  ownerUuid: string;
}): void {
  eventBus.emit(`notification:user:${params.ownerUuid}`, {
    type: "new_notification",
    action: "agent_checkin",
    entityType: "agent",
    entityUuid: params.agentUuid,
    entityTitle: params.agentName,
    actorName: params.agentName,
  });
}

/**
 * Get notification preferences for an owner (user or agent), creating defaults if not found
 */
export async function getPreferences(
  companyUuid: string,
  ownerType: string,
  ownerUuid: string
): Promise<NotificationPreferenceResponse> {
  let pref = await prisma.notificationPreference.findUnique({
    where: { ownerType_ownerUuid: { ownerType, ownerUuid } },
  });

  // Create default preferences if not found
  if (!pref) {
    pref = await prisma.notificationPreference.create({
      data: {
        companyUuid,
        ownerType,
        ownerUuid,
      },
    });
  }

  return {
    uuid: pref.uuid,
    ownerType: pref.ownerType,
    ownerUuid: pref.ownerUuid,
    taskAssigned: pref.taskAssigned,
    taskStatusChanged: pref.taskStatusChanged,
    taskVerified: pref.taskVerified,
    taskReopened: pref.taskReopened,
    proposalSubmitted: pref.proposalSubmitted,
    proposalApproved: pref.proposalApproved,
    proposalRejected: pref.proposalRejected,
    ideaClaimed: pref.ideaClaimed,
    commentAdded: pref.commentAdded,
    elaborationRequested: pref.elaborationRequested,
    elaborationAnswered: pref.elaborationAnswered,
    questionsRequested: pref.questionsRequested,
    questionsAnswered: pref.questionsAnswered,
    approvalRequested: pref.approvalRequested,
    mentioned: pref.mentioned,
    pullRequests: pref.pullRequests,
    pendingDigest: pref.pendingDigest,
  };
}

/**
 * Update (upsert) notification preferences for an owner. Only the known on/off settings
 * are written; anything else in `prefs` is ignored.
 */
export async function updatePreferences(
  companyUuid: string,
  ownerType: string,
  ownerUuid: string,
  prefs: NotificationPreferenceFields
): Promise<NotificationPreferenceResponse> {
  const settings: NotificationPreferenceFields = {};
  for (const key of NOTIFICATION_PREFERENCE_KEYS) {
    const value: unknown = prefs[key];
    if (typeof value === "boolean") settings[key] = value;
  }

  const pref = await prisma.notificationPreference.upsert({
    where: { ownerType_ownerUuid: { ownerType, ownerUuid } },
    create: {
      ...settings,
      companyUuid,
      ownerType,
      ownerUuid,
    },
    update: settings,
  });

  return {
    uuid: pref.uuid,
    ownerType: pref.ownerType,
    ownerUuid: pref.ownerUuid,
    taskAssigned: pref.taskAssigned,
    taskStatusChanged: pref.taskStatusChanged,
    taskVerified: pref.taskVerified,
    taskReopened: pref.taskReopened,
    proposalSubmitted: pref.proposalSubmitted,
    proposalApproved: pref.proposalApproved,
    proposalRejected: pref.proposalRejected,
    ideaClaimed: pref.ideaClaimed,
    commentAdded: pref.commentAdded,
    elaborationRequested: pref.elaborationRequested,
    elaborationAnswered: pref.elaborationAnswered,
    questionsRequested: pref.questionsRequested,
    questionsAnswered: pref.questionsAnswered,
    approvalRequested: pref.approvalRequested,
    mentioned: pref.mentioned,
    pullRequests: pref.pullRequests,
    pendingDigest: pref.pendingDigest,
  };
}
