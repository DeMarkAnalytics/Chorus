// src/services/agent-assignment-release.service.ts
// Release an agent's unfinished work when the agent is deleted (design D5 of
// fix-idea-move-dangling-assignee). Assignments are polymorphic with no DB
// relation, so deleting an Agent (and cascading its AgentInstances) would
// otherwise leave tasks and ideas pointing at a uuid that no longer exists.
//
// Runs inside the caller's transaction so the release and the agent delete
// commit (or roll back) together. Finished work (to_verify/done/closed tasks,
// ideas whose derived status was done when the release began) keeps its
// assignee for history.

import type { ActivityAction } from "@/lib/activity-text";
import { didUpdate } from "@/lib/conditional-update";
import type { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import * as activityService from "@/services/activity.service";
import {
  computeIdeaDerivedStatus,
  normalizeIdeaStatus,
  rollupThemeDerivedStatus,
  type DerivedIdeaStatus,
} from "@/services/idea.service";
import { loadIdeaTaskContexts } from "@/services/idea-task-context.service";
import { withdrawOpenQuestions } from "@/services/task-owner-change";

type ReleaseDb = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

/** Task statuses that count as unfinished work and get returned to `open`. */
export const RELEASABLE_TASK_STATUSES = ["assigned", "in_progress"] as const;

export interface AgentAssignmentReleaseResult {
  releasedTaskUuids: string[];
  releasedIdeaUuids: string[];
  /** Emit SSE changes + activity events. Call only AFTER the transaction commits. */
  publish: () => void;
}

// Same field set releaseTask clears.
const TASK_RELEASE_DATA = {
  status: "open",
  completedAt: null,
  assigneeType: null,
  assigneeUuid: null,
  cwdSource: null,
  cwdHost: null,
  runtimeCwd: null,
  assignedAt: null,
  assignedByType: null,
  assignedByUuid: null,
};

// Same assignee/cwd/provenance fields releaseIdea clears.
const IDEA_ASSIGNEE_CLEAR_DATA = {
  assigneeType: null,
  assigneeUuid: null,
  cwdSource: null,
  cwdHost: null,
  runtimeCwd: null,
  assignedAt: null,
  assignedByType: null,
  assignedByUuid: null,
};

export async function releaseAgentAssignments(
  companyUuid: string,
  agentUuid: string,
  actorUuid: string,
  tx: ReleaseDb,
): Promise<AgentAssignmentReleaseResult> {
  // Instance uuids must be read before the agent delete cascades them away.
  const instances = await tx.agentInstance.findMany({
    where: { companyUuid, agentUuid },
    select: { uuid: true },
  });
  const instanceUuids = instances.map((i) => i.uuid);
  if (instanceUuids.length > 0) {
    // Finished task history can still reference these instances after the delete cascades.
    await tx.activity.createMany({
      data: instanceUuids.map((instanceUuid) => ({
        companyUuid, targetType: "agent_instance", targetUuid: instanceUuid, action: "deleted" satisfies ActivityAction,
        actorType: "user", actorUuid, value: { agentUuid },
      })),
    });
  }

  const assigneeMatch = [
    { assigneeType: "agent", assigneeUuid: agentUuid },
    ...(instanceUuids.length > 0
      ? [{ assigneeType: "agent_instance", assigneeUuid: { in: instanceUuids } }]
      : []),
  ];

  const [taskCandidates, ideas] = await Promise.all([
    tx.task.findMany({
      where: { companyUuid, status: { in: [...RELEASABLE_TASK_STATUSES] }, OR: assigneeMatch },
      select: { uuid: true, projectUuid: true },
      // Written one by one below, in the order in which every other path locks them.
      orderBy: { uuid: "asc" },
    }),
    tx.idea.findMany({
      where: { companyUuid, OR: assigneeMatch },
      select: { uuid: true, projectUuid: true },
    }),
  ]);

  // Derived status is computed on `tx` (not through the global client, which
  // would need a second pool connection while this transaction holds one), and
  // before any idea write, so "done" reflects the pre-release state.
  const derivedByIdea = await computeDerivedStatusesInTx(
    tx, companyUuid, [...new Set(ideas.map((i) => i.projectUuid))],
  );
  const ideaCandidates = ideas.filter((i) => derivedByIdea.get(i.uuid) !== "done");

  // Ideas by uuid before tasks, as a starting task locks them.
  if (ideaCandidates.length > 0) {
    await tx.$queryRaw`SELECT "uuid" FROM "Idea"
      WHERE "companyUuid" = ${companyUuid} AND "uuid" = ANY(${ideaCandidates.map((i) => i.uuid)}::text[])
      ORDER BY "uuid" FOR UPDATE`;
  }

  // Every write checks the assignee again, so a row that someone else has claimed since the read
  // is left alone. Only rows actually updated count as released (activity + SSE).
  const tasks: { uuid: string; projectUuid: string }[] = [];
  for (const task of taskCandidates) {
    const cleared = await didUpdate(tx.task.update({
      where: { companyUuid, uuid: task.uuid, status: { in: [...RELEASABLE_TASK_STATUSES] }, OR: assigneeMatch },
      data: TASK_RELEASE_DATA,
      select: { uuid: true },
    }));
    if (cleared) tasks.push({ uuid: task.uuid, projectUuid: task.projectUuid });
  }
  // As in any release: nobody is left to use the answers, and an open round would block the next owner's submit.
  for (const { uuid } of tasks) await withdrawOpenQuestions(tx, { companyUuid, uuid }, { type: "agent", uuid: agentUuid });

  // releaseIdea semantics: an elaborated Idea keeps its status; anything else
  // returns to open with elaboration state cleared.
  const ideasToRelease: { uuid: string; projectUuid: string }[] = [];
  for (const idea of ideaCandidates) {
    const cleared = await didUpdate(tx.idea.update({
      where: { companyUuid, uuid: idea.uuid, OR: assigneeMatch },
      data: IDEA_ASSIGNEE_CLEAR_DATA,
      select: { uuid: true },
    }));
    if (!cleared) continue;
    // The update locked the row, so this status is current and stays.
    const { status } = await tx.idea.findUniqueOrThrow({ where: { uuid: idea.uuid }, select: { status: true } });
    if (normalizeIdeaStatus(status) !== "elaborated") {
      await tx.idea.update({
        where: { uuid: idea.uuid },
        data: { status: "open", elaborationDepth: null, elaborationStatus: null },
      });
    }
    ideasToRelease.push({ uuid: idea.uuid, projectUuid: idea.projectUuid });
  }

  const publishers: Array<() => void> = [];
  const released = [
    ...tasks.map((t) => ({ targetType: "task" as const, ...t })),
    ...ideasToRelease.map((i) => ({ targetType: "idea" as const, ...i })),
  ];
  for (const entity of released) {
    const { publish } = await activityService.createActivityInTx(tx, {
      companyUuid,
      projectUuid: entity.projectUuid,
      targetType: entity.targetType,
      targetUuid: entity.uuid,
      actorType: "user",
      actorUuid,
      action: "released",
      ...(entity.targetType === "task" && {
        value: { previousAssigneeType: "agent", previousAssigneeUuid: agentUuid, notifyPreviousOwner: false },
      }),
    });
    publishers.push(publish);
  }

  return {
    releasedTaskUuids: tasks.map((t) => t.uuid),
    releasedIdeaUuids: ideasToRelease.map((i) => i.uuid),
    publish: () => {
      for (const entity of released) {
        eventBus.emitChange({
          companyUuid,
          projectUuid: entity.projectUuid,
          entityType: entity.targetType,
          entityUuid: entity.uuid,
          action: "updated",
        });
      }
      for (const publish of publishers) publish();
    },
  };
}

/**
 * Batched derived status for every Idea in the given projects, mirroring
 * getIdeasWithDerivedStatus (own status from the latest approved / any pending
 * proposal and its tasks, then theme rollup over same-project direct children)
 * but reading through the caller's transaction client via the shared
 * idea-task loader. Three queries total (ideas, proposals, tasks).
 */
async function computeDerivedStatusesInTx(
  tx: ReleaseDb,
  companyUuid: string,
  projectUuids: string[],
): Promise<Map<string, DerivedIdeaStatus>> {
  const result = new Map<string, DerivedIdeaStatus>();
  if (projectUuids.length === 0) return result;

  const ideas = await tx.idea.findMany({
    where: { companyUuid, projectUuid: { in: projectUuids } },
    select: { uuid: true, projectUuid: true, status: true, elaborationStatus: true, parentUuid: true, isContainer: true },
  });
  // Shared batched loader on the transaction client: proposal inputs are only
  // honored within the idea's own project; linked tasks (Task.ideaUuid) join
  // the latest approved proposal's tasks.
  const contexts = await loadIdeaTaskContexts(tx, companyUuid, ideas);

  type IdeaNode = (typeof ideas)[number];
  const base = new Map<string, DerivedIdeaStatus>();
  const byUuid = new Map<string, IdeaNode>(ideas.map((i) => [i.uuid, i]));
  const childrenByParent = new Map<string, string[]>();
  for (const idea of ideas) {
    base.set(idea.uuid, computeIdeaDerivedStatus(idea, contexts.get(idea.uuid)).derivedStatus);
    const parent = idea.parentUuid ? byUuid.get(idea.parentUuid) : undefined;
    if (parent && parent.projectUuid === idea.projectUuid) {
      const siblings = childrenByParent.get(parent.uuid) ?? [];
      siblings.push(idea.uuid);
      childrenByParent.set(parent.uuid, siblings);
    }
  }

  // Malformed parent cycles keep their own status, as in the tracker query.
  // Each Idea has at most one parent, so a parent-chain walk finds every cycle.
  const cyclic = new Set<string>();
  const scanned = new Set<string>();
  for (const idea of ideas) {
    const path: string[] = [];
    const index = new Map<string, number>();
    let current: string | undefined = idea.uuid;
    while (current && !scanned.has(current)) {
      const start = index.get(current);
      if (start !== undefined) {
        for (const member of path.slice(start)) cyclic.add(member);
        break;
      }
      index.set(current, path.length);
      path.push(current);
      const node: IdeaNode = byUuid.get(current)!;
      const parent: IdeaNode | undefined = node.parentUuid ? byUuid.get(node.parentUuid) : undefined;
      current = parent && parent.projectUuid === node.projectUuid ? parent.uuid : undefined;
    }
    for (const member of path) scanned.add(member);
  }

  // Theme rollup: a container with children takes its status from its direct
  // children (acyclic by construction above). Resolved with an explicit
  // post-order stack rather than recursion: parent chains have no depth limit,
  // and a deep legal tree must not overflow the call stack.
  const rollsUp = (uuid: string) =>
    byUuid.get(uuid)!.isContainer && (childrenByParent.get(uuid)?.length ?? 0) > 0 && !cyclic.has(uuid);
  for (const idea of ideas) {
    if (result.has(idea.uuid)) continue;
    const stack: Array<{ uuid: string; expanded: boolean }> = [{ uuid: idea.uuid, expanded: false }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (result.has(frame.uuid)) {
        stack.pop();
        continue;
      }
      if (!rollsUp(frame.uuid)) {
        result.set(frame.uuid, base.get(frame.uuid)!);
        stack.pop();
        continue;
      }
      const children = childrenByParent.get(frame.uuid)!;
      if (!frame.expanded) {
        frame.expanded = true;
        for (const child of children) {
          if (!result.has(child)) stack.push({ uuid: child, expanded: false });
        }
        continue;
      }
      result.set(frame.uuid, rollupThemeDerivedStatus(children.map((c) => result.get(c)!)).derivedStatus);
      stack.pop();
    }
  }
  return result;
}
