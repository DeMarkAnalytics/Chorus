// Gathers Chorus lifecycle signals per agent and resolves each agent's pixel-workspace activity.

import { prisma } from "@/lib/prisma";
import { isTurnRunning } from "@/lib/agent-busy-time";
import {
  resolveActivity,
  type ActivityEntityRef,
  type AgentLifecycleSignals,
  type ResolvedActivity,
} from "@/lib/agent-activity";
import { getReportedActivitiesForAgents } from "@/services/session.service";

const RESEARCH_TRIGGER = "research_requested";
// Claimed tasks count as work; in_progress first so it is the one shown.
const WORK_STATUS_ORDER = ["in_progress", "assigned", "to_verify"];

export interface AgentActivityQuery {
  // Limit lifecycle signals to one project; reports are agent-wide.
  projectUuid?: string;
  now?: Date;
}

type Assignee = { assigneeType: string | null; assigneeUuid: string | null };

function signalsFor(map: Map<string, AgentLifecycleSignals>, agentUuid: string): AgentLifecycleSignals {
  let s = map.get(agentUuid);
  if (!s) {
    s = {};
    map.set(agentUuid, s);
  }
  return s;
}

function push<K extends keyof AgentLifecycleSignals>(
  s: AgentLifecycleSignals,
  key: K,
  item: NonNullable<AgentLifecycleSignals[K]>[number],
) {
  ((s[key] ??= []) as unknown[]).push(item);
}

export async function getAgentActivities(
  companyUuid: string,
  agentUuids: string[],
  { projectUuid, now = new Date() }: AgentActivityQuery = {},
): Promise<Map<string, ResolvedActivity>> {
  const result = new Map<string, ResolvedActivity>();
  if (agentUuids.length === 0) return result;

  const instances = await prisma.agentInstance.findMany({
    where: { companyUuid, agentUuid: { in: agentUuids } },
    select: { uuid: true, agentUuid: true },
  });
  const instanceToAgent = new Map(instances.map((i) => [i.uuid, i.agentUuid]));
  const assignedToAgents = {
    OR: [
      { assigneeType: "agent", assigneeUuid: { in: agentUuids } },
      ...(instances.length > 0
        ? [{ assigneeType: "agent_instance", assigneeUuid: { in: [...instanceToAgent.keys()] } }]
        : []),
    ],
  };
  const agentOf = (a: Assignee): string | null =>
    !a.assigneeUuid
      ? null
      : a.assigneeType === "agent_instance"
        ? instanceToAgent.get(a.assigneeUuid) ?? null
        : a.assigneeUuid;
  const project = projectUuid ? { projectUuid } : {};

  const [tasks, ideas, proposals, turns, reported] = await Promise.all([
    prisma.task.findMany({
      where: { companyUuid, ...project, status: { in: WORK_STATUS_ORDER }, ...assignedToAgents },
      select: { uuid: true, title: true, status: true, assigneeType: true, assigneeUuid: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.idea.findMany({
      where: { companyUuid, ...project, status: "elaborating", ...assignedToAgents },
      select: { uuid: true, title: true, assigneeType: true, assigneeUuid: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.proposal.findMany({
      where: {
        companyUuid,
        ...project,
        status: "draft",
        createdByType: "agent",
        createdByUuid: { in: agentUuids },
      },
      select: { uuid: true, title: true, createdByUuid: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.daemonSessionTurn.findMany({
      where: {
        status: "running",
        endedAt: null,
        trigger: RESEARCH_TRIGGER,
        session: { companyUuid, agentUuid: { in: agentUuids }, directIdeaUuid: { not: null } },
      },
      select: {
        status: true,
        trigger: true,
        startedAt: true,
        endedAt: true,
        session: { select: { agentUuid: true, directIdeaUuid: true } },
      },
    }),
    getReportedActivitiesForAgents(companyUuid, agentUuids, now),
  ]);

  const signals = new Map<string, AgentLifecycleSignals>();

  const byStatus = (t: { status: string }) => WORK_STATUS_ORDER.indexOf(t.status);
  for (const t of [...tasks].sort((a, b) => byStatus(a) - byStatus(b))) {
    const agentUuid = agentOf(t);
    if (!agentUuid) continue;
    const s = signalsFor(signals, agentUuid);
    const ref: ActivityEntityRef = { type: "task", uuid: t.uuid, title: t.title };
    push(s, "workingTasks", ref);
    if (t.status === "to_verify") push(s, "waitingOnHuman", { on: "human", kind: "review", entity: ref });
  }
  for (const i of ideas) {
    const agentUuid = agentOf(i);
    if (agentUuid) push(signalsFor(signals, agentUuid), "planning", { type: "idea", uuid: i.uuid, title: i.title });
  }
  for (const p of proposals) {
    push(signalsFor(signals, p.createdByUuid), "planning", { type: "proposal", uuid: p.uuid, title: p.title });
  }

  const liveResearch = turns.filter((t) => isTurnRunning({ ...t, cliLeaseExpiresAt: null }, now));
  if (liveResearch.length > 0) {
    const researchIdeas = await prisma.idea.findMany({
      where: {
        companyUuid,
        ...project,
        uuid: { in: liveResearch.map((t) => t.session.directIdeaUuid!) },
      },
      select: { uuid: true, title: true },
    });
    const ideaByUuid = new Map(researchIdeas.map((i) => [i.uuid, i]));
    for (const t of liveResearch) {
      const idea = ideaByUuid.get(t.session.directIdeaUuid!);
      if (idea) {
        push(signalsFor(signals, t.session.agentUuid), "researching", {
          type: "idea",
          uuid: idea.uuid,
          title: idea.title,
        });
      }
    }
  }

  for (const agentUuid of agentUuids) {
    result.set(
      agentUuid,
      resolveActivity({ lifecycle: signals.get(agentUuid) ?? {}, reported: reported.get(agentUuid), now }),
    );
  }
  return result;
}
