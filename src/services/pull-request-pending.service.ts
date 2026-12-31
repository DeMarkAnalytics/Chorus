// The pull requests that wait for a person's merge, as the Pending list shows them, and "Not now".
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { getGitHost } from "@/services/git-hosts/registry";
import { workOf } from "@/services/idea-branches/finished-work";
import { startIdleRefresh } from "@/services/idea-branches/refresh";
import { workInclude } from "@/services/idea-branches/work-include";
import { personsOf, type NoticeTarget } from "@/services/idea-notice.service";
import { accessibleProjectUuids } from "@/services/project-access.service";
import type { UserAuthContext } from "@/types/auth";

export const PULL_REQUEST_KEY = "pull_request_ready:";

export interface ReadyPullRequest {
  branchUuid: string;
  sha: string;
  since: Date;
  number: number;
  repository: string;
  /** The name of the Git host. */
  host: string;
  url: string | null;
  projectUuid: string;
  /** Its task when it has exactly one, or else the idea. */
  target: NoticeTarget;
  taskCount: number;
  /** An instance of an agent is given as its agent. */
  assignee: { type: string | null; uuid: string | null };
  /** false: a review recorded in Chorus covers the newest commit, not an approval on the host. */
  isApprovedOnHost: boolean;
}

/** The pull requests that are ready for this person to merge, also those that "Not now" hides. */
async function readyFor(companyUuid: string, userUuid: string, projectUuids: string[], branchUuid?: string) {
  const rows = await prisma.ideaBranch.findMany({
    where: {
      companyUuid, uuid: branchUuid, prNumber: { not: null }, repository: { idea: { projectUuid: { in: projectUuids } } },
      watches: { some: { readySha: { not: null }, readySince: { not: null } } },
    },
    include: {
      ...workInclude, watches: true,
      repository: { select: { repo: true, hostId: true, idea: { select: {
        uuid: true, title: true, projectUuid: true, status: true, elaborationStatus: true, assigneeType: true, assigneeUuid: true, createdByUuid: true,
      } } } },
    },
  });
  if (!rows.length) return [];
  const persons = await personsOf(prisma, companyUuid, rows.map(({ repository }) => repository.idea));
  return rows.filter(({ repository }) => persons.get(repository.idea.uuid) === userUuid);
}

/** What the Pending list of this person shows. */
export async function listReadyPullRequests(companyUuid: string, userUuid: string, projectUuids: string[]): Promise<ReadyPullRequest[]> {
  const rows = (await readyFor(companyUuid, userUuid, projectUuids)).filter(({ watches: [{ readySha, hiddenSha }] }) => hiddenSha !== readySha);
  if (!rows.length) return [];
  const work = await workOf(prisma, companyUuid, rows);
  const pinned = rows.flatMap(({ uuid, repository: { idea } }) => [idea, ...work.get(uuid)!.tasks])
    .flatMap(({ assigneeType, assigneeUuid }) => (assigneeType === "agent_instance" && assigneeUuid) || []);
  const instances = pinned.length ? await prisma.agentInstance.findMany({ where: { companyUuid, uuid: { in: pinned } }, select: { uuid: true, agentUuid: true } }) : [];
  const agentOf = (instanceUuid: string | null) => instances.find(({ uuid }) => uuid === instanceUuid)?.agentUuid ?? null;
  return rows.map(({ uuid, prNumber, prUrl, approvedSha, repository: { repo, hostId, idea }, watches: [{ readySha, readySince }] }) => {
    const { tasks } = work.get(uuid)!;
    const task = tasks.length === 1 ? tasks[0] : null;
    const { assigneeType, assigneeUuid } = task ?? idea;
    return {
      branchUuid: uuid, sha: readySha!, since: readySince!, number: prNumber!, repository: repo, host: getGitHost(hostId)?.displayName ?? hostId, url: prUrl,
      projectUuid: idea.projectUuid,
      target: task ? { type: "task", uuid: task.uuid, title: task.title } : { type: "idea", uuid: idea.uuid, title: idea.title },
      taskCount: tasks.length, assignee: assigneeType === "agent_instance" ? { type: "agent", uuid: agentOf(assigneeUuid) } : { type: assigneeType, uuid: assigneeUuid },
      isApprovedOnHost: approvedSha === readySha,
    };
  });
}

type HideResult = { ok: true } | { ok: false; reason: "stale" };

/** Changes `hiddenSha` while the pull request is still ready at the commit that the person saw. */
async function setHidden({ companyUuid, ...auth }: UserAuthContext, itemKey: string, sha: string, isHidden: boolean): Promise<HideResult> {
  const branchUuid = itemKey.slice(PULL_REQUEST_KEY.length);
  const isMine = (await readyFor(companyUuid, auth.actorUuid, await accessibleProjectUuids({ companyUuid, ...auth }), branchUuid)).length > 0;
  const changed = isMine && await didUpdate(prisma.pullRequestWatch.update({
    where: { branchUuid, readySha: sha, ...(isHidden ? { OR: [{ hiddenSha: null }, { hiddenSha: { not: sha } }] } : { hiddenSha: sha }) },
    data: { hiddenSha: isHidden ? sha : null }, select: { branchUuid: true },
  }));
  return changed ? { ok: true } : { ok: false, reason: "stale" };
}

/** "Not now": hides it until a newer commit is ready. */
export const hidePullRequest = (auth: UserAuthContext, itemKey: string, sha: string) => setHidden(auth, itemKey, sha, true);
export const showPullRequestAgain = (auth: UserAuthContext, itemKey: string, sha: string) => setHidden(auth, itemKey, sha, false);

/** Reads the listed pull requests that were not checked a moment ago. Does not wait: a changed one updates the open list. */
export const startReadyRefresh = (companyUuid: string, branchUuids: string[]) => startIdleRefresh(companyUuid, branchUuids);
