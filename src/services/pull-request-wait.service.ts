// The pull request that a blocked task waits for: its link, its status, and what the block shows of it.
import type { AwaitedPullRequest, IdeaBranch } from "@/generated/prisma/client";
import { didUpdate } from "@/lib/conditional-update";
import { eventBus } from "@/lib/event-bus";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { TaskBlockPullRequest } from "@/lib/task-block";
import { connectedGitHosts, getConnectionContext, noteReadResults, type GitHostReadError } from "@/services/git-hosts/connection.service";
import { readGitHostPullRequests, type GitHostResult, type PullRequestFacts } from "@/services/git-hosts/provider";
import { getGitHost, listGitHosts } from "@/services/git-hosts/registry";
import { canReadHost, countedSource, countedStatus, type CountedStatus } from "@/services/idea-branches/counted-status";
import type { ResearchDb } from "@/services/research-eligibility.service";

const FIRST_READ_LIMIT_MS = 10_000;

export type PullRequestLink = Pick<AwaitedPullRequest, "hostId" | "repo" | "repoKey" | "number" | "url">;
type HostRead = Pick<AwaitedPullRequest, "hostStatus" | "hostReadAt" | "hostError" | "changesRequested" | "approved">;
type Awaited = Pick<AwaitedPullRequest, "hostId" | "repoKey" | "number"> & HostRead;
type PullRequestRecord = IdeaBranch & { repository: { hostId: string; repoKey: string } };

const NEVER_READ: HostRead = { hostStatus: null, hostReadAt: null, hostError: null, changesRequested: null, approved: null };

export const pullRequestName = ({ repo, number }: { repo: string; number: number }) => `${repo}#${number}`;
/** The same for a record and a link that name the same pull request of one host. */
export const pullRequestKey = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`;

/** null: no Git host that Chorus knows has this link. */
export function parsePullRequestLink(link: string): PullRequestLink | null {
  for (const host of listGitHosts()) {
    const found = host.parsePullRequestUrl(link);
    if (found) return { ...found, hostId: host.id, repoKey: found.repo.toLowerCase() };
  }
  return null;
}

export const isSamePullRequest = (a: PullRequestLink, b: PullRequestLink) => a.hostId === b.hostId && a.repoKey === b.repoKey && a.number === b.number;

/** What one read changes. A failed one keeps what is known. */
const factsOf = (result: GitHostResult<PullRequestFacts>, readAt: Date): Partial<HostRead> => result.ok
  ? {
      hostStatus: result.status, hostReadAt: readAt, hostError: null, changesRequested: result.changesRequested,
      approved: result.approvedSha === undefined ? null : result.approvedSha === result.headSha,
    }
  : { hostError: result.code };

// ===== Status =====

interface PullRequestState {
  status: CountedStatus;
  shown: Pick<TaskBlockPullRequest, "status" | "problem" | "waitsForReport">;
  /** Whether Chorus can find out about the merge: from the Git host, or from the reports on a record of the same pull request. */
  isWatched: boolean;
}

/** The host's newest answer about one pull request, whichever row stores it. */
function newestAnswer(awaited: Awaited, same: PullRequestRecord[]): Omit<HostRead, "hostError"> {
  const ofRecords = same.map(({ hostStatus, hostReadAt, changesRequested, approvedSha, headSha }) =>
    ({ hostStatus, hostReadAt, changesRequested, approved: approvedSha !== null && approvedSha === headSha }));
  return ofRecords.reduce<Omit<HostRead, "hostError">>((newest, one) => (Number(one.hostReadAt) > Number(newest.hostReadAt) ? one : newest), awaited);
}

function stateOf(awaited: Awaited, records: PullRequestRecord[], connected: boolean): PullRequestState {
  const same = records.filter(({ prNumber, repository }) =>
    prNumber === awaited.number && repository.hostId === awaited.hostId && repository.repoKey === awaited.repoKey);
  const report = same.filter(({ reportedStatus }) => reportedStatus !== null)
    .reduce<PullRequestRecord | null>((newest, record) => (Number(record.reportedAt) > Number(newest?.reportedAt ?? 0) ? record : newest), null);
  const { hostStatus, hostReadAt, changesRequested, approved } = newestAnswer(awaited, same);
  const row = { hostStatus, hostReadAt, hostError: awaited.hostError, reportedStatus: report?.reportedStatus ?? null, reportedAt: report?.reportedAt ?? null };
  // A merge is final for the host. A report of one is outdated once the host gave a later answer.
  const isMerged = same.some((record) =>
    record.hostStatus === "merged" || (countedStatus(record, { connected }) === "merged" && Number(record.reportedAt) > Number(hostReadAt)));
  const status = isMerged ? "merged" : countedStatus(row, { connected });
  const problem = connected ? awaited.hostError as GitHostReadError | null : "not_connected";
  const label = status === "unknown" ? null
    : countedSource(row, { connected }) === "report" || (status !== "open" && status !== "approved") ? status
      : changesRequested ? "changes_requested" : approved ? "approved" : "open";
  const isReadable = canReadHost(awaited.hostError, { connected });
  return {
    status, shown: { status: label, problem: status === "merged" ? null : problem, ...(!isReadable && report && { waitsForReport: true as const }) },
    isWatched: isReadable || report !== null,
  };
}

/** The state of each of these pull requests of one company, in the same order. */
export async function awaitedStates(db: ResearchDb, companyUuid: string, awaited: Awaited[]): Promise<PullRequestState[]> {
  if (!awaited.length) return [];
  const connected = await connectedGitHosts(companyUuid, db);
  const records = await db.ideaBranch.findMany({
    where: {
      companyUuid, prNumber: { in: awaited.map(({ number }) => number) },
      // One join. A condition for each pull request would add one each. `stateOf` picks the exact ones.
      repository: { hostId: { in: awaited.map(({ hostId }) => hostId) }, repoKey: { in: awaited.map(({ repoKey }) => repoKey) } },
    },
    include: { repository: { select: { hostId: true, repoKey: true } } },
  });
  return awaited.map((one) => stateOf(one, records, connected.has(one.hostId)));
}

/** A pull request as a message names it: nothing about it is stored with the message. */
export type PullRequestRef = Pick<AwaitedPullRequest, "hostId" | "repoKey" | "number">;

/** The status of each of these pull requests, in the same order, read as `awaitedStates` reads it: from the recorded branch, else from the awaited row. */
export async function pullRequestStatuses(db: ResearchDb, companyUuid: string, refs: PullRequestRef[]): Promise<CountedStatus[]> {
  if (!refs.length) return [];
  const known = await db.awaitedPullRequest.findMany({
    where: { companyUuid, OR: refs.map(({ hostId, repoKey, number }) => ({ hostId, repoKey, number })) },
  });
  const awaited = refs.map(({ hostId, repoKey, number }) => ({
    ...NEVER_READ, ...known.find((one) => one.hostId === hostId && one.repoKey === repoKey && one.number === number), hostId, repoKey, number,
  }));
  return (await awaitedStates(db, companyUuid, awaited)).map(({ status }) => status);
}

/** What the blocks show of the pull requests with these UUIDs. */
export async function blockPullRequests(db: ResearchDb, companyUuid: string, uuids: string[]): Promise<Map<string, TaskBlockPullRequest>> {
  if (!uuids.length) return new Map();
  const awaited = await db.awaitedPullRequest.findMany({ where: { companyUuid, uuid: { in: uuids } } });
  const states = await awaitedStates(db, companyUuid, awaited);
  return new Map(awaited.map((one, index) => [one.uuid, { url: one.url, name: pullRequestName(one), host: getGitHost(one.hostId)?.displayName ?? one.hostId, ...states[index].shown }]));
}

// ===== Before a task starts to wait =====

export type WaitRefusal = "already_merged" | "no_access" | "not_watched";

export interface FirstRead { facts: Partial<HostRead>; readAt: Date }

/** Reads the pull request once. Returns what was read, or why a task can't wait for it. */
export async function checkBeforeWait(companyUuid: string, link: PullRequestLink): Promise<{ read: FirstRead } | { refusal: WaitRefusal }> {
  const { hostId, repo, repoKey, number } = link;
  const context = await getConnectionContext(companyUuid, hostId);
  const readAt = new Date();
  let facts: Partial<HostRead> = {};
  if (context?.ok) {
    const results = await readGitHostPullRequests(context.provider, { token: context.token, signal: AbortSignal.timeout(FIRST_READ_LIMIT_MS) }, [{ repo, number }]);
    await noteReadResults(companyUuid, hostId, context.secret, results);
    facts = factsOf(results[0], readAt);
  } else if (context) facts = { hostError: context.code };

  const known = await prisma.awaitedPullRequest.findUnique({ where: { companyUuid_hostId_repoKey_number: { companyUuid, hostId, repoKey, number } } });
  const isNewest = !known?.hostReadAt || known.hostReadAt < readAt;
  const current: Awaited = { ...NEVER_READ, ...known, ...(isNewest && facts), hostId, repoKey, number };
  const [{ status, isWatched }] = await awaitedStates(prisma, companyUuid, [current]);
  if (status === "merged") return { refusal: "already_merged" };
  // A host that only fails for a moment is read again by the timer.
  if (!isWatched) return { refusal: current.hostError === "no_access" ? "no_access" : "not_watched" };
  return { read: { facts, readAt } };
}

/** A later read can be faster, and what it stored stays. */
const unlessReadSince = (readAt: Date) => ({ OR: [{ hostReadAt: null }, { hostReadAt: { lt: readAt } }] });

/** Saves the pull request for a task that starts to wait. Keeps its row locked, so that `removeUnused` sees the task. */
export async function saveAwaited(tx: ResearchDb, companyUuid: string, link: PullRequestLink, { facts, readAt }: FirstRead): Promise<string> {
  const { hostId, repoKey, number } = link;
  const { uuid } = await tx.awaitedPullRequest.upsert({
    where: { companyUuid_hostId_repoKey_number: { companyUuid, hostId, repoKey, number } },
    create: { companyUuid, ...link, ...facts }, update: { url: link.url }, select: { uuid: true },
  });
  await tx.awaitedPullRequest.updateMany({ where: { uuid, ...unlessReadSince(readAt) }, data: facts });
  return uuid;
}

// ===== For the reads of the timer and the pages =====

/** The pull requests on this host that tasks wait for and that it has not called merged. */
export const unmergedAwaited = (companyUuid: string, hostId: string) => prisma.awaitedPullRequest.findMany({
  where: { companyUuid, hostId, OR: [{ hostStatus: null }, { hostStatus: { not: "merged" } }] }, include: { tasks: { select: { uuid: true, projectUuid: true } } },
});

function updateTaskPages({ companyUuid, tasks }: Awaited & { companyUuid: string; tasks: { uuid: string; projectUuid: string }[] }) {
  for (const { uuid, projectUuid } of tasks) eventBus.emitChange({ companyUuid, projectUuid, entityType: "task", entityUuid: uuid, action: "updated" });
}

/** Stores the results of a read for every task that waits for one of these pull requests. `resultOf`: undefined when it was not read. */
export async function storeAwaited(
  companyUuid: string, hostId: string, readAt: Date, resultOf: (key: string) => GitHostResult<PullRequestFacts> | undefined,
): Promise<void> {
  for (const row of await unmergedAwaited(companyUuid, hostId)) {
    const result = resultOf(pullRequestKey(row.repo, row.number));
    if (!result) continue;
    const { hostReadAt, ...shown } = factsOf(result, readAt);
    const isStored = await didUpdate(prisma.awaitedPullRequest.update({
      where: { uuid: row.uuid, ...unlessReadSince(readAt) }, data: { ...shown, ...(hostReadAt && { hostReadAt }) }, select: { uuid: true },
    }));
    if (isStored && Object.entries(shown).some(([key, value]) => row[key as keyof typeof shown] !== value)) updateTaskPages(row);
  }
}

/** Nothing can be read now: the blocks say why. */
export async function markAwaitedUnread(companyUuid: string, hostId: string, hostError: GitHostReadError): Promise<void> {
  for (const row of await unmergedAwaited(companyUuid, hostId)) {
    if (row.hostError === hostError) continue;
    const { count } = await prisma.awaitedPullRequest.updateMany({ where: { uuid: row.uuid }, data: { hostError } });
    if (count) updateTaskPages(row);
  }
}

/** Deletes the pull requests that no task waits for any more. */
export async function removeUnused(): Promise<void> {
  const unused = await prisma.awaitedPullRequest.findMany({ where: { tasks: { none: {} } }, select: { uuid: true } });
  for (const { uuid } of unused) {
    await prisma.$transaction(async (tx: ExtendedTransactionClient) => {
      // A task that starts to wait holds this lock until it is saved. The second statement then sees that task.
      await tx.$queryRaw`SELECT "uuid" FROM "AwaitedPullRequest" WHERE "uuid" = ${uuid} FOR UPDATE`;
      await tx.$executeRaw`DELETE FROM "AwaitedPullRequest" WHERE "uuid" = ${uuid} AND NOT EXISTS (SELECT 1 FROM "Task" WHERE "blockedPullRequestUuid" = ${uuid})`;
    });
  }
}
