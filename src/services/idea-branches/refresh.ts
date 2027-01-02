// Reads the status of recorded pull requests from their Git host. The only code that uses both the records and the hosts.
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@/generated/prisma/client";
import { didUpdate } from "@/lib/conditional-update";
import logger from "@/lib/logger";
import { createDedicatedDatabaseClient, prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { allConnections, connectedGitHosts, getConnectionContext, noteReadResults, noteWatchStart, recheckConnection, type GitHostReadError } from "@/services/git-hosts/connection.service";
import { readGitHostPullRequests, type GitHostResult, type PullRequestFacts } from "@/services/git-hosts/provider";
import { findUnfinishedSets } from "@/services/task-set.service";
import { refreshOpenReviews, refreshReviewState } from "@/services/pull-request-review-notice.service";
import { startWatches } from "@/services/pull-request-watch-marks.service";
import { refreshPullRequestWatch, refreshWatchedPullRequests } from "@/services/pull-request-watch.service";
import { markAwaitedUnread, pullRequestKey, removeUnused, storeAwaited, unmergedAwaited } from "@/services/pull-request-wait.service";
import { settleAwaited } from "@/services/pull-request-wait-settle.service";
import { refreshSets, refreshSetsOfIdea } from "@/services/task-set-notice.service";
import { inRepository, linkedTasks, lockIdea, noteChange, pageUpdate, updateRecordPages } from "./change";
import { refreshChecks } from "./checks";
import { fixFeatureBranchName } from "./feature-branch-name";
import { workOf } from "./finished-work";
import { isFinished } from "./shown-status";
import { workInclude } from "./work-include";

const log = logger.child({ module: "pull-request-refresh" });

export const REFRESH_INTERVAL_MS = 3 * 60_000;
/** A page that opens reads only what was not checked in this time. */
const RECHECK_AFTER_MS = 30_000;
const READ_LIMIT_MS = 2 * 60_000;
/** A host can work out conflicts only when it is asked: of 25 pull requests 24 were unknown at first, and none 8 s later (2027-01-01). */
const SECOND_READ_AFTER_MS = 10_000;
const REFRESH_LOCK_KEY = 7_265_340_102;
const SYSTEM = { type: "system", actorUuid: "" };

// `not` and `notIn` leave out rows with null, which were never read.
const hostStatusIsNot = (...statuses: string[]): Prisma.IdeaBranchWhereInput => ({ OR: [{ hostStatus: null }, { hostStatus: { notIn: statuses } }] });

// By what the host said, not by what was reported: a reported merge is still checked. A closed pull request can be
// opened again, so it counts as finished only if the last check succeeded and nobody reported a status after it.
const unfinished = (): Prisma.IdeaBranchWhereInput => ({ OR: [
  hostStatusIsNot("merged", "closed"),
  { hostStatus: "closed", OR: [{ hostError: { not: null } }, { reportedAt: { gt: prisma.ideaBranch.fields.hostReadAt } }] },
] });

/** The closed pull requests whose work isn't finished: they can be opened again too. */
async function closedWithOpenWork(companyUuid: string, hostId: string): Promise<string[]> {
  const rows = await prisma.ideaBranch.findMany({ where: { companyUuid, prNumber: { not: null }, hostStatus: "closed", repository: { hostId } }, include: workInclude });
  const work = await workOf(prisma, companyUuid, rows);
  return rows.map(({ uuid }) => uuid).filter((uuid) => !work.get(uuid)!.finished);
}

type Row = Prisma.IdeaBranchGetPayload<{ include: typeof inRepository }>;

/**
 * Stores one result, unless the pull request was corrected or read again since `readAt`. Two reads can start in the same millisecond,
 * so the status must be the same too. Returns whether the record now shows something else.
 */
async function store(row: Row, readAt: Date, result: GitHostResult<PullRequestFacts>): Promise<boolean> {
  const { companyUuid, prNumber } = row;
  const write = (db: Pick<ExtendedTransactionClient, "ideaBranch">, data: Prisma.IdeaBranchUpdateInput) =>
    didUpdate(db.ideaBranch.update({ where: { uuid: row.uuid, prNumber, hostCheckedAt: readAt, hostStatus: row.hostStatus }, data, select: { uuid: true } }));
  if (!result.ok) {
    if (!await write(prisma, { hostError: result.code }) || row.hostError === result.code) return false;
    await updateRecordPages(row);
    return true;
  }
  const { status, headBranch: branch, headSha, additions, deletions, changedFiles, mergedAt, canMerge, hasConflict, changesRequested } = result;
  // An approval that can't be read now stays as it was, but never for a newer commit.
  const approvedSha = result.approvedSha !== undefined ? result.approvedSha : headSha === row.headSha ? row.approvedSha : null;
  const reviews = result.reviews.map((review) => ({ ...review, submittedAt: review.submittedAt.toISOString() }));
  const shown = { hostStatus: status, branch, headSha, additions, deletions, changedFiles, mergedAt, canMerge, hasConflict, changesRequested, approvedSha, reviews, hostError: null };
  const data = { ...shown, approvalUnread: result.approvedSha === undefined, hostReadAt: readAt };
  const isNewlyFinished = status !== row.hostStatus && isFinished({ status });
  const isRenamed = branch !== row.branch;
  if (!isNewlyFinished && !isRenamed) {
    const isChanged = Object.entries(shown).some(([key, value]) => !isDeepStrictEqual(value, row[key as keyof typeof shown]));
    if (!await write(prisma, data) || !isChanged) return false;
    await updateRecordPages(row);
    return true;
  }
  const { idea, repo } = row.repository;
  const tasks = await linkedTasks(row.uuid);
  const publish = await prisma.$transaction(async (tx) => {
    await lockIdea(tx, companyUuid, idea);
    if (!await write(tx, data)) return null;
    if (isRenamed) await fixFeatureBranchName(tx, idea.uuid, branch);
    if (!isNewlyFinished) return pageUpdate(companyUuid, idea, tasks);
    return noteChange(tx, { ...SYSTEM, companyUuid }, idea, status === "merged" ? "pull_request_merged" : "pull_request_closed", {
      repo, branch, pullRequest: prNumber,
    }, tasks);
  });
  publish?.();
  return Boolean(publish);
}

/** Nothing can be read now: shows that on every record that would have been read. Returns the records that changed. */
async function markUnread(uuids: string[], code: GitHostReadError): Promise<Row[]> {
  const changed = await prisma.ideaBranch.updateManyAndReturn({
    where: { uuid: { in: uuids }, prNumber: { not: null }, OR: [{ hostError: null }, { hostError: { not: code } }] },
    data: { hostError: code }, include: inRepository,
  });
  for (const row of changed) await updateRecordPages(row);
  return changed;
}

type ReadOptions = {
  signal?: AbortSignal;
  /** Reads every pull request that a blocked task waits for too, with its records. */
  withAwaited?: boolean;
  checkedBefore?: Date;
  /** What the first read of this tick stored stays when this one fails. */
  isSecondRead?: boolean;
  /** Gets the ideas with a record that changed: what a set waits for and the review state can be different now. */
  changedIdeas?: Set<string>;
};

/** Reads the matching pull requests of one connection. Returns false when there are none. */
async function readFromHost(companyUuid: string, hostId: string, matching: Prisma.IdeaBranchWhereInput, { signal, withAwaited, checkedBefore, isSecondRead, changedIdeas }: ReadOptions = {}): Promise<boolean> {
  const awaited = withAwaited ? await unmergedAwaited(companyUuid, hostId) : [];
  const ofAwaited = { AND: [hostStatusIsNot("merged"), { OR: awaited.map(({ repoKey, number }) => ({ prNumber: number, repository: { repoKey } })) }] };
  const found = await prisma.ideaBranch.findMany({
    where: { AND: [awaited.length ? { OR: [matching, ofAwaited] } : matching, { companyUuid, prNumber: { not: null }, repository: { hostId } }] }, select: { uuid: true },
  });
  if (!found.length && !awaited.length) return false;
  const uuids = found.map(({ uuid }) => uuid);
  const context = await getConnectionContext(companyUuid, hostId);
  if (!context) return true;
  if (!context.ok) {
    if (isSecondRead) return true;
    for (const row of await markUnread(uuids, context.code)) changedIdeas?.add(row.repository.idea.uuid);
    if (withAwaited) await markAwaitedUnread(companyUuid, hostId, context.code);
    return true;
  }

  // Marks the records as being read, so that pages that open meanwhile don't read them again.
  const readAt = new Date();
  const mine: string[] = [];
  for (const uuid of uuids) {
    const where = { uuid, prNumber: { not: null }, ...(checkedBefore && { OR: [{ hostCheckedAt: null }, { hostCheckedAt: { lt: checkedBefore } }] }) };
    if (await didUpdate(prisma.ideaBranch.update({ where, data: { hostCheckedAt: readAt }, select: { uuid: true } }))) mine.push(uuid);
  }
  const rows = await prisma.ideaBranch.findMany({ where: { uuid: { in: mine }, prNumber: { not: null }, hostCheckedAt: readAt }, include: inRepository });
  // Each pull request once, also when several ideas recorded it or several tasks wait for it.
  const refs = new Map([...awaited, ...rows.map(({ repository, prNumber }) => ({ repo: repository.repo, number: prNumber! }))]
    .map(({ repo, number }) => [pullRequestKey(repo, number), { repo, number }]));
  if (!refs.size) return true;
  const limit = AbortSignal.timeout(READ_LIMIT_MS);
  const results = await readGitHostPullRequests(
    context.provider,
    { token: context.token, signal: signal ? AbortSignal.any([signal, limit]) : limit },
    [...refs.values()],
  );
  await noteReadResults(companyUuid, hostId, context.secret, results);
  const resultOf = new Map([...refs.keys()].map((key, index) => [key, results[index]] as const).filter(([, result]) => !isSecondRead || result.ok));
  await storeAwaited(companyUuid, hostId, readAt, (key) => resultOf.get(key));
  for (const row of rows) {
    const result = resultOf.get(pullRequestKey(row.repository.repo, row.prNumber!));
    if (!result) continue;
    // For example an idea that was moved or deleted during the read. The next check reads the record again.
    const isChanged = await store(row, readAt, result).catch((err) => log.warn({ err, branchUuid: row.uuid }, "Could not store a pull request status"));
    if (isChanged) changedIdeas?.add(row.repository.idea.uuid);
  }
  // Before anything tells people or agents what was read here.
  for (const ideaUuid of new Set(rows.map(({ repository }) => repository.idea.uuid))) {
    await startWatches(ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not start to watch the pull requests of an idea"));
  }
  return true;
}

/** A pull request that was merged can let a later set or a waiting task start, and one that was closed keeps them waiting. */
async function tellChanges(companyUuid: string, changedIdeas: Set<string>, signal?: AbortSignal): Promise<void> {
  for (const ideaUuid of changedIdeas) {
    await refreshSetsOfIdea(companyUuid, ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not tell the idea's owner about its sets"));
    await refreshReviewState(ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not tell what the pull requests of an idea need"));
    await refreshPullRequestWatch(ideaUuid).catch((err) => log.error({ err, ideaUuid }, "Could not tell what is new about the pull requests of an idea"));
  }
  await settleAwaited({ companyUuid, signal }).catch((err) => log.error({ err, companyUuid }, "Could not update the tasks that wait for a pull request"));
}

async function readFromHosts(companyUuid: string, matching: Prisma.IdeaBranchWhereInput, options?: ReadOptions) {
  const changedIdeas = new Set<string>();
  for (const hostId of await connectedGitHosts(companyUuid)) {
    await noteWatchStart(companyUuid, hostId);
    await readFromHost(companyUuid, hostId, matching, { ...options, changedIdeas });
  }
  await tellChanges(companyUuid, changedIdeas);
}

/** Reads these records now. A merge is final, so a merged pull request is not read again. */
export const refreshBranches = (companyUuid: string, branchUuids: string[]): Promise<void> =>
  readFromHosts(companyUuid, { AND: [{ uuid: { in: branchUuids } }, hostStatusIsNot("merged")] });

/** Reads the records of an idea that were not checked a moment ago. Closed ones too: they can be opened again. */
export const refreshIdeaBranches = (companyUuid: string, ideaUuid: string): Promise<void> =>
  readFromHosts(companyUuid, { AND: [{ repository: { ideaUuid } }, hostStatusIsNot("merged")] }, { checkedBefore: new Date(Date.now() - RECHECK_AFTER_MS) });

const refreshIdle = (companyUuid: string, branchUuids: string[]): Promise<void> =>
  readFromHosts(companyUuid, { AND: [{ uuid: { in: branchUuids } }, hostStatusIsNot("merged")] }, { checkedBefore: new Date(Date.now() - RECHECK_AFTER_MS) });

function inBackground(refresh: Promise<void>) {
  refresh.catch((err) => log.error({ err }, "Could not refresh pull requests"));
}
/** These three don't wait: no page or tool waits for a Git host. */
export const startRefresh = (companyUuid: string, branchUuids: string[]) => inBackground(refreshBranches(companyUuid, branchUuids));
/** Only those that were not checked a moment ago. */
export const startIdleRefresh = (companyUuid: string, branchUuids: string[]) => inBackground(refreshIdle(companyUuid, branchUuids));
export const startIdeaRefresh = (companyUuid: string, ideaUuid: string) => inBackground(refreshIdeaBranches(companyUuid, ideaUuid));

// ===== Timer =====

/**
 * Runs `work` unless another server instance is running it. The lock belongs to a connection of its own and ends with it,
 * also when the process dies. `signal` aborts when that connection is lost.
 */
async function withRefreshLock(work: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
  const lost = new AbortController();
  // The embedded database serves one server instance and one connection.
  if (process.env.CHORUS_USE_PGLITE === "1") {
    await work(lost.signal);
    return true;
  }
  const client = createDedicatedDatabaseClient();
  client.on("error", () => lost.abort());
  client.on("end", () => lost.abort());
  try {
    await client.connect();
    const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [REFRESH_LOCK_KEY]);
    if (!rows[0]?.locked) return false;
    await work(lost.signal);
    return true;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Tells the owners of ideas what is new about their sets, for every proposal with a later set that isn't finished. Companies
 * without a connection too: their sets follow the tasks and what agents report. With a connection, it first reads the pull
 * requests that hold back a set and that this tick has not read: a closed one can be opened again and merged.
 */
async function refreshWaitingSets(signal: AbortSignal, tickStart: Date): Promise<void> {
  const companies = await prisma.taskSet.findMany({ where: { status: "active", position: { gt: 1 } }, select: { companyUuid: true }, distinct: ["companyUuid"] });
  for (const { companyUuid } of companies) {
    if (signal.aborted) return;
    try {
      const proposals = await findUnfinishedSets(prisma, companyUuid);
      const heldBackBy = [...new Set(proposals.flatMap((proposal) => proposal.heldBackBy))];
      if (heldBackBy.length) {
        const matching = { AND: [{ uuid: { in: heldBackBy } }, hostStatusIsNot("merged")] };
        // The waits after a refused token and a rate limit apply here as well: `readFromHost` asks the connection first.
        for (const hostId of await connectedGitHosts(companyUuid)) await readFromHost(companyUuid, hostId, matching, { signal, checkedBefore: tickStart });
      }
      for (const { proposalUuid } of proposals) {
        await refreshSets(proposalUuid).catch((err) => log.error({ err, proposalUuid }, "Could not tell the idea's owner about its sets"));
      }
    } catch (err) {
      log.error({ err, companyUuid }, "Could not refresh the sets of a company");
    }
  }
}

/** Asks once more about the open pull requests for which the host didn't know yet whether there is a conflict or a merge is possible, and tells what is new. */
async function readUnknownAgain(signal: AbortSignal, tickStart: Date): Promise<void> {
  const matching: Prisma.IdeaBranchWhereInput = {
    hostStatus: { in: ["draft", "open", "approved"] }, hostError: null, hostReadAt: { gte: tickStart }, OR: [{ hasConflict: null }, { canMerge: null }],
  };
  const unknown = await prisma.ideaBranch.findMany({ where: { AND: [matching, { prNumber: { not: null } }] }, select: { companyUuid: true, repository: { select: { hostId: true } } } });
  const connections = new Map(unknown.map(({ companyUuid, repository: { hostId } }) => [JSON.stringify([companyUuid, hostId]), { companyUuid, hostId }]));
  if (!connections.size) return;
  await delay(SECOND_READ_AFTER_MS, undefined, { signal }).catch(() => {});
  for (const { companyUuid, hostId } of connections.values()) {
    if (signal.aborted) return;
    const changedIdeas = new Set<string>();
    await readFromHost(companyUuid, hostId, matching, { signal, isSecondRead: true, changedIdeas })
      .then(() => tellChanges(companyUuid, changedIdeas, signal))
      .catch((err) => log.error({ err, companyUuid, hostId }, "Could not read the pull requests of a company again"));
  }
}

let running = false;

/**
 * Reads every pull request that is not finished on its host, for all companies with a connection, then looks at the sets that
 * wait, at the open shared pull requests and at the tasks that wait for one, for all companies, reads the checks, tells what is
 * new about each pull request, and asks once more about a merge state that the host didn't know yet.
 * Returns false when another tick is still running.
 */
export async function runPullRequestRefresh(): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    return await withRefreshLock(async (signal) => {
      const tickStart = new Date();
      const connections = await allConnections();
      for (const { companyUuid, hostId } of connections) {
        if (signal.aborted) return;
        await noteWatchStart(companyUuid, hostId)
          .then(() => closedWithOpenWork(companyUuid, hostId))
          .then((closed) => readFromHost(companyUuid, hostId, { OR: [unfinished(), { uuid: { in: closed } }] }, { signal, withAwaited: true }))
          .then((hadWork) => recheckConnection(companyUuid, hostId, signal, { hadWork }))
          .catch((err) => log.error({ err, companyUuid, hostId }, "Could not refresh the pull requests of a company"));
      }
      await refreshWaitingSets(signal, tickStart);
      await refreshOpenReviews(signal);
      await settleAwaited({ signal }).catch((err) => log.error({ err }, "Could not update the tasks that wait for a pull request"));
      await removeUnused().catch((err) => log.error({ err }, "Could not delete the pull requests that no task waits for"));
      // After the above, because it can take long and nothing there needs it.
      for (const { companyUuid, hostId } of connections) {
        if (signal.aborted) return;
        await refreshChecks(companyUuid, hostId, signal).catch((err) => log.error({ err, companyUuid, hostId }, "Could not refresh the checks of a company"));
      }
      // After the reads above, so that one message has everything that they found.
      await refreshWatchedPullRequests(signal);
      // Last, because it waits, and no other news may wait with it.
      await readUnknownAgain(signal, tickStart).catch((err) => log.error({ err }, "Could not look for pull requests to read again"));
    });
  } finally {
    running = false;
  }
}

const timer = globalThis as unknown as { __chorusPullRequestRefresh?: ReturnType<typeof setInterval> };

/** Starts the timer once per process (called from src/instrumentation.ts). */
export function startPullRequestRefresh(): void {
  if (timer.__chorusPullRequestRefresh) return;
  timer.__chorusPullRequestRefresh = setInterval(() => {
    runPullRequestRefresh().catch((err) => log.error({ err }, "Pull request refresh failed"));
  }, REFRESH_INTERVAL_MS);
  timer.__chorusPullRequestRefresh.unref?.();
}

export function stopPullRequestRefresh(): void {
  clearInterval(timer.__chorusPullRequestRefresh);
  timer.__chorusPullRequestRefresh = undefined;
}
