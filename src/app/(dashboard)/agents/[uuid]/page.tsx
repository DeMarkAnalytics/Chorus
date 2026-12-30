import { getServerAuthContext } from "@/lib/auth-server";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import logger from "@/lib/logger";
import { readCapabilities } from "@/services/agent-capabilities.service";
import { getAgentDashboard } from "@/services/agent-dashboard.service";
import { getAgentQueue, type AgentQueue } from "@/services/agent-queue.service";
import { getBlockersToClear } from "@/services/blockers-to-clear.service";
import type { AuthContext } from "@/types/auth";
import { notFound } from "next/navigation";
import { BlockersToClear } from "../blockers-to-clear";
import { CapabilityDetail } from "../capabilities";
import { getAgentBackLink, type AgentSearchParams } from "../navigation";
import { QueueList } from "../queue-list";
import { AgentDetail, type AgentSummary } from "./agent-detail";
import { sessionLimits } from "./actions";
import { SessionLimits } from "./session-limits";

async function readSummary(auth: AuthContext, uuid: string): Promise<AgentSummary | null> {
  try {
    const { agents: [agent], generatedAt } = await getAgentDashboard(auth, undefined, uuid);
    if (!agent) return null;

    return {
      generatedAt,
      online: agent.online,
      ownerName: agent.owner?.name ?? null,
      activeSessions: agent.activeSessions,
      lastHeartbeatAt: agent.lastHeartbeatAt,
      busyPct: agent.busyPct,
      historyComplete: agent.historyComplete,
      tokens: agent.tokens,
      planLimits: agent.planLimits,
      limits: agent.limits,
    };
  } catch (error) {
    logger.error({ err: error, agentUuid: uuid }, "Failed to read agent summary");
    return null;
  }
}

async function readCapabilitySnapshot(auth: AuthContext, uuid: string) {
  try {
    const snapshot = await readCapabilities(auth.companyUuid, uuid);
    if (snapshot) return snapshot;
    logger.error({ agentUuid: uuid }, "Agent capabilities not found");
  } catch (error) {
    logger.error({ err: error, agentUuid: uuid }, "Failed to read agent capabilities");
  }
  return { status: "unavailable", reportedAt: null, items: null };
}

async function readQueue(auth: AuthContext, uuid: string): Promise<AgentQueue | null> {
  try {
    const queue = await getAgentQueue(auth, uuid);
    if (!queue) logger.error({ agentUuid: uuid }, "Agent queue not found");
    return queue;
  } catch (error) {
    logger.error({ err: error, agentUuid: uuid }, "Failed to read agent queue");
    return null;
  }
}

async function readBlockers(auth: AuthContext, queue: AgentQueue) {
  try {
    return await getBlockersToClear(auth, queue);
  } catch (error) {
    logger.error({ err: error, agentUuid: queue.agent.uuid }, "Failed to read blockers to clear");
    return null;
  }
}

export default async function AgentPage({ params, searchParams }: {
  params: Promise<{ uuid: string }>;
  searchParams?: Promise<AgentSearchParams>;
}) {
  const [{ uuid }, query] = await Promise.all([params, searchParams ?? {}]);
  const [auth, limits] = await Promise.all([getServerAuthContext(), sessionLimits(uuid)]);
  if (!auth || !canViewAgentDashboard(auth) || !limits) notFound();
  const [snapshot, summary, queue] = await Promise.all([
    readCapabilitySnapshot(auth, uuid), readSummary(auth, uuid), readQueue(auth, uuid),
  ]);

  const blockers = queue && await readBlockers(auth, queue);

  const queueList = queue && {
    agent: { name: queue.agent.name },
    now: queue.now,
    inProgress: queue.inProgress,
    nextUp: queue.nextUp,
    totals: { now: queue.totals.now, inProgress: queue.totals.inProgress, nextUp: queue.totals.nextUp },
  };

  return (
    <AgentDetail
      key={uuid}
      name={limits.name}
      summary={summary}
      backLink={getAgentBackLink(query)}
      capabilities={<CapabilityDetail snapshot={snapshot} />}
      blockers={queue && <BlockersToClear groups={blockers} agentName={queue.agent.name}
        asOf={queue.generatedAt} viewerUuid={auth.actorUuid} />}
      queue={<QueueList queue={queueList} viewerUuid={auth.actorUuid} />}
      limits={(limits.effective || limits.company) && <SessionLimits uuid={uuid} initial={limits} />}
    />
  );
}
