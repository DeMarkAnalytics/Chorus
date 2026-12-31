// Decides who sees where assigned work runs (instance ID, host and folder). Everything that returns an assignee
// or a stored activity value goes through here.

import { prisma } from "@/lib/prisma";
import { connectionReadableAgents } from "@/lib/agent-management";
import type { AssigneeInstanceInfo } from "@/lib/uuid-resolver";
import { recordedBranchNameWarning } from "@/services/idea-branches/branch-name";
import { hideStoredBlockers, parseStoredValue } from "@/services/task-link-access.service";
import type { AuthContext } from "@/types/auth";

type Db = Pick<typeof prisma, "agent" | "agentInstance">;
type StoredAssignee = { assigneeType?: string | null; assigneeUuid?: string | null };

/** Pinned instances by ID, each with whether the viewer may see its details. */
export type AssigneeInstances = Map<string, { info: AssigneeInstanceInfo; readable: boolean }>;

/** The instances with these IDs, and which of their agents and `agentUuids` the viewer may see. */
async function loadReadable(
  companyUuid: string, viewer: AuthContext | null, instanceUuids: string[], agentUuids: string[], db: Db,
): Promise<{ instances: AssigneeInstances; readable: Set<string> }> {
  const rows = instanceUuids.length === 0 ? [] : await db.agentInstance.findMany({
    where: { companyUuid, uuid: { in: [...new Set(instanceUuids)] } },
    select: { uuid: true, agentUuid: true, host: true, cwd: true },
  });
  const candidates = [...new Set([...rows.map((row) => row.agentUuid), ...agentUuids])];
  const agents = !viewer || candidates.length === 0 ? [] : await db.agent.findMany({
    where: { uuid: { in: candidates }, ...connectionReadableAgents(viewer) },
    select: { uuid: true },
  });
  const readable = new Set(agents.map((agent) => agent.uuid));
  const instances = new Map(rows.map(({ uuid, ...info }) => [uuid, { info, readable: readable.has(info.agentUuid) }]));
  return { instances, readable };
}

/** Loads the pinned instances of a whole list, with one access check. Without a viewer, no details may be shown. */
export async function loadAssigneeInstances(
  companyUuid: string,
  viewer: AuthContext | null,
  assignees: StoredAssignee[],
  db: Db = prisma,
): Promise<AssigneeInstances> {
  const pinned = assignees.flatMap(({ assigneeType, assigneeUuid }) =>
    assigneeType === "agent_instance" && assigneeUuid ? [assigneeUuid] : []);
  return (await loadReadable(companyUuid, viewer, pinned, [], db)).instances;
}

/** A pinned assignee as the viewer may see it: unchanged, or as a plain assignment to the agent. */
export function assigneeForViewer<T extends { type: string; uuid: string }>(
  assignee: T,
  instances: AssigneeInstances,
): T | null {
  if (assignee.type !== "agent_instance") return assignee;
  const instance = instances.get(assignee.uuid);
  if (!instance) return null;
  return instance.readable ? assignee : { ...assignee, type: "agent", uuid: instance.info.agentUuid };
}

/** `assigneeForViewer` with the host and folder of an instance the viewer may see. */
export function assigneeWithInstance<T extends { type: string; uuid: string }>(
  assignee: T | null,
  instances: AssigneeInstances,
): (T & { instance?: AssigneeInstanceInfo }) | null {
  const shown = assignee && assigneeForViewer(assignee, instances);
  const instance = shown?.type === "agent_instance" ? instances.get(shown.uuid) : undefined;
  return shown && instance ? { ...shown, instance: instance.info } : shown;
}

// Older assignments stored targetHost and targetCwd.
const RUN_TARGET_KEY = /^(instanceUuid|targetHost|targetCwd|resolvedCwd\w*|resolvedRuntimeCwd|temporary\w*)$/;

type StoredBlocker = { assignee: { type: string; uuid: string } };
const isPinnedBlocker = (blocker: unknown): blocker is StoredBlocker => {
  const assignee = (blocker as { assignee?: { type?: unknown; uuid?: unknown } | null } | null)?.assignee;
  return assignee?.type === "agent_instance" && typeof assignee.uuid === "string";
};

/** The agents and instances that one stored value names, or null when it holds no run target. */
function runTargetOf(value: Record<string, unknown>) {
  const pinned = value.assigneeType === "agent_instance";
  if (!pinned && !Object.keys(value).some((key) => RUN_TARGET_KEY.test(key))) return null;
  const ids = (candidates: unknown[]) => candidates.filter((id): id is string => typeof id === "string" && id !== "");
  return {
    agents: ids([
      value.resolvedCwdAgentUuid, value.temporaryAgentUuid, value.agentUuid,
      value.assigneeType === "agent" ? value.assigneeUuid : null,
    ]),
    instances: ids([value.instanceUuid, value.resolvedCwdAgentInstanceUuid, pinned ? value.assigneeUuid : null]),
  };
}

/** Hides stored run targets of agents whose connections the viewer may not see. A target that names no known agent is hidden. */
async function hideRunTargets<T extends { value: unknown }>(viewer: AuthContext, activities: T[]): Promise<T[]> {
  const stored = activities.map((activity) => {
    const value = parseStoredValue(activity.value) as Record<string, unknown> | null;
    if (!value) return null;
    const target = runTargetOf(value);
    const blockers = Array.isArray(value.blockers) ? value.blockers.filter(isPinnedBlocker) : [];
    return target || blockers.length > 0 ? { value, target, blockers } : null;
  });
  const found = stored.filter((entry) => entry !== null);
  if (found.length === 0) return activities;

  const { instances, readable } = await loadReadable(
    viewer.companyUuid,
    viewer,
    found.flatMap(({ target, blockers }) => [...(target?.instances ?? []), ...blockers.map((blocker) => blocker.assignee.uuid)]),
    found.flatMap(({ target }) => target?.agents ?? []),
    prisma,
  );
  const agentOf = (instanceUuid: string) => instances.get(instanceUuid)?.info.agentUuid;
  // The stored name outlives a deleted agent and its instances.
  const storedAssignee = (assignee: StoredBlocker["assignee"]) =>
    assigneeForViewer(assignee, instances) ?? { ...assignee, type: "agent", uuid: null };

  return activities.map((activity, index) => {
    const entry = stored[index];
    if (!entry) return activity;
    let value = entry.value;
    if (entry.target) {
      const agents = [...entry.target.agents, ...entry.target.instances.flatMap((uuid) => agentOf(uuid) ?? [])];
      if (agents.length === 0 || !agents.every((uuid) => readable.has(uuid))) {
        value = Object.fromEntries(Object.entries(value).filter(([key]) => !RUN_TARGET_KEY.test(key)));
        if (value.assigneeType === "agent_instance") {
          value = { ...value, assigneeType: "agent", assigneeUuid: agentOf(String(value.assigneeUuid)) ?? agents[0] ?? null };
        }
      }
    }
    if (entry.blockers.length > 0) {
      value = {
        ...value,
        blockers: (value.blockers as unknown[]).map((blocker) =>
          isPinnedBlocker(blocker) ? { ...blocker, assignee: storedAssignee(blocker.assignee) } : blocker),
      };
    }
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(value) : value };
  });
}

const BRANCH_RECORD_ACTIONS = new Set([
  "branch_recorded", "branch_record_changed", "branch_record_removed", "pull_request_merged", "pull_request_closed",
  "final_review_recorded",
]);

/** Stored activities as the viewer may see them. The caller has already checked access to `ownProjects`. */
export async function activitiesForViewer<T extends { action: string; value: unknown }>(
  viewer: AuthContext,
  ownProjects: string[],
  activities: T[],
): Promise<T[]> {
  const visible = await hideRunTargets(viewer, await hideStoredBlockers(viewer, ownProjects, activities));
  if (viewer.type !== "agent") return visible;
  return visible.map((activity) => {
    if (!BRANCH_RECORD_ACTIONS.has(activity.action)) return activity;
    const value = parseStoredValue(activity.value);
    if (!value || !("branch" in value) || typeof value.branch !== "string") return activity;
    const branchNameWarning = recordedBranchNameWarning(value.branch);
    if (!branchNameWarning) return activity;
    const marked = { ...value, branchNameWarning };
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(marked) : marked };
  });
}
