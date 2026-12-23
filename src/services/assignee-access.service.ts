// Decides who sees where assigned work runs (instance ID, host and folder). Everything that returns an assignee
// or a stored activity value goes through here.

import { prisma } from "@/lib/prisma";
import { connectionReadableAgents } from "@/lib/agent-management";
import type { AssigneeInstanceInfo } from "@/lib/uuid-resolver";
import { hideStoredBlockers, parseStoredValue } from "@/services/task-link-access.service";
import type { AuthContext } from "@/types/auth";

type Db = Pick<typeof prisma, "agent" | "agentInstance">;
type StoredAssignee = { assigneeType?: string | null; assigneeUuid?: string | null };

/** Pinned instances by ID, each with whether the viewer may see its details. */
export type AssigneeInstances = Map<string, { info: AssigneeInstanceInfo; readable: boolean }>;

async function findInstances(companyUuid: string, instanceUuids: string[], db: Db) {
  const unique = [...new Set(instanceUuids)];
  if (unique.length === 0) return [];
  return db.agentInstance.findMany({
    where: { companyUuid, uuid: { in: unique } },
    select: { uuid: true, agentUuid: true, host: true, cwd: true },
  });
}

async function readableAgents(viewer: AuthContext | null, agentUuids: string[], db: Db): Promise<Set<string>> {
  const unique = [...new Set(agentUuids)];
  if (!viewer || unique.length === 0) return new Set();
  const agents = await db.agent.findMany({
    where: { uuid: { in: unique }, ...connectionReadableAgents(viewer) },
    select: { uuid: true },
  });
  return new Set(agents.map((agent) => agent.uuid));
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
  const rows = await findInstances(companyUuid, pinned, db);
  const readable = await readableAgents(viewer, rows.map((row) => row.agentUuid), db);
  return new Map(rows.map(({ uuid, ...info }) => [uuid, { info, readable: readable.has(info.agentUuid) }]));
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

const RUN_TARGET_KEY = /^(instanceUuid|resolvedCwd\w*|resolvedRuntimeCwd|temporary\w*)$/;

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

  const rows = await findInstances(viewer.companyUuid, found.flatMap(({ target, blockers }) =>
    [...(target?.instances ?? []), ...blockers.map((blocker) => blocker.assignee.uuid)]), prisma);
  const agentOf = new Map(rows.map((row) => [row.uuid, row.agentUuid]));
  const readable = await readableAgents(
    viewer, [...agentOf.values(), ...found.flatMap(({ target }) => target?.agents ?? [])], prisma,
  );
  const instances: AssigneeInstances = new Map(rows.map(({ uuid, ...info }) =>
    [uuid, { info, readable: readable.has(info.agentUuid) }]));

  return activities.map((activity, index) => {
    const entry = stored[index];
    if (!entry) return activity;
    let value = entry.value;
    if (entry.target) {
      const agents = [...entry.target.agents, ...entry.target.instances.flatMap((uuid) => agentOf.get(uuid) ?? [])];
      if (agents.length === 0 || !agents.every((uuid) => readable.has(uuid))) {
        value = Object.fromEntries(Object.entries(value).filter(([key]) => !RUN_TARGET_KEY.test(key)));
        if (value.assigneeType === "agent_instance") {
          value = { ...value, assigneeType: "agent", assigneeUuid: agentOf.get(String(value.assigneeUuid)) ?? agents[0] ?? null };
        }
      }
    }
    if (entry.blockers.length > 0) {
      value = {
        ...value,
        blockers: (value.blockers as unknown[]).map((blocker) =>
          isPinnedBlocker(blocker) ? { ...blocker, assignee: assigneeForViewer(blocker.assignee, instances) } : blocker),
      };
    }
    return { ...activity, value: typeof activity.value === "string" ? JSON.stringify(value) : value };
  });
}

/** Stored activities as the viewer may see them. The caller has already checked access to `ownProjects`. */
export async function activitiesForViewer<T extends { action: string; value: unknown }>(
  viewer: AuthContext,
  ownProjects: string[],
  activities: T[],
): Promise<T[]> {
  return hideRunTargets(viewer, await hideStoredBlockers(viewer, ownProjects, activities));
}
