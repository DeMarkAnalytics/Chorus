import { prisma } from "@/lib/prisma";
import { groupBy } from "@/lib/group-by";
import type { AgentNote, BlockerToClear } from "./blockers-to-clear.service";
import { connectionAvailability } from "./daemon-connection.service";
import { decisionId, loadDecisions, runStoppedAt } from "./pending-stop-decisions";
import { latestPlanLimitSamples, planLimitResetsAt, PLAN_LIMIT_RETENTION_MS, type PlanLimitSampleRow } from "./plan-limit.service";

type Connection = { status: string; lastSeenAt: Date; clientType: string };

export function blockerAgentNote(
  agentUuid: string, connections: Connection[], samples: PlanLimitSampleRow[], stoppedAt: Date | undefined, now: Date,
): AgentNote | null {
  if (!connections.length) return null;
  const { live, offlineSince } = connectionAvailability(connections, now.getTime());
  if (offlineSince) return { kind: "offline", since: offlineSince.toISOString() };
  const resets = live.map(({ clientType }) => planLimitResetsAt(samples, agentUuid, clientType, now));
  if (resets.every((reset) => reset !== null)) {
    return { kind: "limit", until: new Date(Math.min(...resets.map((reset) => reset.getTime()))).toISOString() };
  }
  return stoppedAt ? { kind: "stopped", at: stoppedAt.toISOString() } : null;
}

const runKey = (agent: string, type: string, uuid: string) => `${agent}:${type}:${uuid}`;

export async function loadBlockerNotes(companyUuid: string, rows: BlockerToClear[], now: Date) {
  const pairs = new Map<string, { agentUuid: string; entityType: string; entityUuid: string }>();
  const agents = new Set<string>();
  for (const { item, actors } of rows) {
    for (const actor of actors) {
      if (actor.type !== "agent") continue;
      agents.add(actor.uuid);
      pairs.set(runKey(actor.uuid, item.type, item.uuid), { agentUuid: actor.uuid, entityType: item.type, entityUuid: item.uuid });
    }
  }
  if (!agents.size) return;
  const agentUuids = [...agents];
  const [connections, samples, runs] = await Promise.all([
    prisma.daemonConnection.findMany({
      where: { companyUuid, agentUuid: { in: agentUuids } },
      select: { agentUuid: true, status: true, lastSeenAt: true, clientType: true },
    }),
    latestPlanLimitSamples(companyUuid, agentUuids, now, new Date(now.getTime() - PLAN_LIMIT_RETENTION_MS)),
    // Pick the newest execution for the exact actor and item in the database. A later
    // completed or resumed run supersedes an interrupted run.
    prisma.$queryRaw<{ uuid: string; agentUuid: string; entityType: string; entityUuid: string; status: string; updatedAt: Date }[]>`
      SELECT DISTINCT ON (run."agentUuid", run."entityType", run."entityUuid")
        run."uuid", run."agentUuid", run."entityType", run."entityUuid", run."status", run."updatedAt"
      FROM "DaemonExecution" run
      JOIN jsonb_to_recordset(${JSON.stringify([...pairs.values()])}::jsonb)
        AS pair("agentUuid" text, "entityType" text, "entityUuid" text)
        USING ("agentUuid", "entityType", "entityUuid")
      WHERE run."companyUuid" = ${companyUuid}
      ORDER BY run."agentUuid", run."entityType", run."entityUuid", COALESCE(run."startedAt", run."createdAt") DESC, run."id" DESC`,
  ]);
  const interrupted = runs.filter((run) => run.status === "interrupted");
  const decisions = await loadDecisions(companyUuid, interrupted.map((run) => `exec_interrupted:${run.uuid}`));
  const stops = new Map(interrupted.map((run) => [
    runKey(run.agentUuid, run.entityType, run.entityUuid),
    runStoppedAt(run, decisions.get(decisionId(`exec_interrupted:${run.uuid}`, run.updatedAt.toISOString()))),
  ]));
  const connectionsByAgent = groupBy(connections, (connection) => connection.agentUuid);
  const samplesByAgent = groupBy(samples, (sample) => sample.agentUuid);
  for (const { item, actors } of rows) {
    for (const actor of actors) {
      if (actor.type !== "agent") continue;
      actor.note = blockerAgentNote(actor.uuid, connectionsByAgent.get(actor.uuid) ?? [], samplesByAgent.get(actor.uuid) ?? [],
        stops.get(runKey(actor.uuid, item.type, item.uuid)), now);
    }
  }
}
