// src/services/turn-project.service.ts
// Maps a daemon session to the project it works on, from its business key only (never guessed).

import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { parseSessionAnchor } from "@/lib/session-anchor";

export interface SessionProjectTarget {
  projectUuid: string;
  entityType: "task" | "proposal" | "idea";
  entityUuid: string;
  title: string;
}

export interface SessionKey {
  sessionId: string;
  directIdeaUuid: string | null;
}

/** Resolve each session's anchored entity; unmappable or other-company sessions are absent. */
export async function resolveSessionProjects(
  companyUuid: string,
  sessions: SessionKey[]
): Promise<Map<string, SessionProjectTarget>> {
  const refs = new Map<string, { entityType: SessionProjectTarget["entityType"]; entityUuid: string }>();
  for (const s of sessions) {
    const a = parseSessionAnchor(s.sessionId, s.directIdeaUuid);
    if (a.kind === "task" || a.kind === "review") refs.set(s.sessionId, { entityType: a.entityType, entityUuid: a.entityUuid });
    else if (a.kind === "idea") refs.set(s.sessionId, { entityType: "idea", entityUuid: a.sessionId });
    // A CLI-registered idea session has a random sessionId; its idea lineage is directIdeaUuid.
    else if (s.directIdeaUuid) refs.set(s.sessionId, { entityType: "idea", entityUuid: s.directIdeaUuid });
  }
  const uuidsOf = (t: SessionProjectTarget["entityType"]) =>
    [...new Set([...refs.values()].filter((r) => r.entityType === t).map((r) => r.entityUuid))];
  const find = (t: SessionProjectTarget["entityType"]) => {
    const uuids = uuidsOf(t);
    if (!uuids.length) return Promise.resolve([]);
    const args = { where: { uuid: { in: uuids }, companyUuid }, select: { uuid: true, projectUuid: true, title: true } } as const;
    return t === "task" ? prisma.task.findMany(args) : t === "proposal" ? prisma.proposal.findMany(args) : prisma.idea.findMany(args);
  };
  const [tasks, proposals, ideas] = await Promise.all([find("task"), find("proposal"), find("idea")]);
  const byType = {
    task: new Map(tasks.map((e) => [e.uuid, e])),
    proposal: new Map(proposals.map((e) => [e.uuid, e])),
    idea: new Map(ideas.map((e) => [e.uuid, e])),
  };
  const out = new Map<string, SessionProjectTarget>();
  for (const [sessionId, ref] of refs) {
    const e = byType[ref.entityType].get(ref.entityUuid);
    if (e) out.set(sessionId, { projectUuid: e.projectUuid, entityType: ref.entityType, entityUuid: ref.entityUuid, title: e.title });
  }
  return out;
}

/**
 * A turn start/end changes the project's pixel workspace, which refreshes on project
 * change events: emit one for the project the session works on (nothing if unmappable).
 */
export async function emitTurnProjectChange(companyUuid: string, sessionUuid: string): Promise<void> {
  try {
    const session = await prisma.daemonSession.findUnique({
      where: { uuid: sessionUuid },
      select: { sessionId: true, directIdeaUuid: true },
    });
    if (!session) return;
    const target = (await resolveSessionProjects(companyUuid, [session])).get(session.sessionId);
    if (!target) return;
    eventBus.emitChange({
      companyUuid,
      projectUuid: target.projectUuid,
      entityType: target.entityType,
      entityUuid: target.entityUuid,
      action: "updated",
    });
  } catch (err) {
    logger.warn({ err, sessionUuid }, "turn project change emit failed");
  }
}
