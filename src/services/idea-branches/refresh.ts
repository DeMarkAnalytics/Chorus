// Reads the status of recorded pull requests from their Git host. The only code that uses both the records and the hosts.
import type { Prisma } from "@/generated/prisma/client";
import { didUpdate } from "@/lib/conditional-update";
import logger from "@/lib/logger";
import { createDedicatedDatabaseClient, prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { connectedGitHosts, getConnectionContext, noteReadResults, recheckConnection, type GitHostReadError } from "@/services/git-hosts/connection.service";
import { readGitHostPullRequests, type GitHostResult, type PullRequestFacts } from "@/services/git-hosts/provider";
import { lockIdea, noteChange, pageUpdate, withTasks } from "./change";
import { fixFeatureBranchName } from "./feature-branch-name";
import { isFinished } from "./shown-status";

const log = logger.child({ module: "pull-request-refresh" });

export const REFRESH_INTERVAL_MS = 3 * 60_000;
/** A page that opens reads only what was not checked in this time. */
const RECHECK_AFTER_MS = 30_000;
const READ_LIMIT_MS = 2 * 60_000;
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

const inRepository = { repository: { select: { repo: true, hostId: true, idea: { select: { uuid: true, projectUuid: true } } } } } as const;
type Row = Prisma.IdeaBranchGetPayload<{ include: typeof inRepository }>;

const linkedTasks = async (branchUuid: string) =>
  (await prisma.ideaBranch.findUnique({ where: { uuid: branchUuid }, select: withTasks }))?.tasks ?? [];

async function updatePages(row: Row) {
  pageUpdate(row.companyUuid, row.repository.idea, await linkedTasks(row.uuid))();
}

const isSame = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

/** Stores one result, unless the pull request was corrected or read again since `readAt`. Two reads can start in the same millisecond, so the status must be the same too. */
async function store(row: Row, readAt: Date, result: GitHostResult<PullRequestFacts>): Promise<void> {
  const { companyUuid, prNumber } = row;
  const write = (db: Pick<ExtendedTransactionClient, "ideaBranch">, data: Prisma.IdeaBranchUpdateInput) =>
    didUpdate(db.ideaBranch.update({ where: { uuid: row.uuid, prNumber, hostCheckedAt: readAt, hostStatus: row.hostStatus }, data, select: { uuid: true } }));
  if (!result.ok) {
    if (await write(prisma, { hostError: result.code }) && row.hostError !== result.code) await updatePages(row);
    return;
  }
  const { status, headBranch: branch, headSha, additions, deletions, changedFiles, mergedAt, canMerge } = result;
  const shown = { hostStatus: status, branch, headSha, additions, deletions, changedFiles, mergedAt, canMerge, hostError: null };
  const data = { ...shown, hostReadAt: readAt };
  const isNewlyFinished = status !== row.hostStatus && isFinished({ status });
  const isRenamed = branch !== row.branch;
  if (!isNewlyFinished && !isRenamed) {
    const isChanged = Object.entries(shown).some(([key, value]) => !isSame(value, row[key as keyof typeof shown]));
    if (await write(prisma, data) && isChanged) await updatePages(row);
    return;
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
}

/** Nothing can be read now: shows that on every record that would have been read. */
async function markUnread(uuids: string[], code: GitHostReadError): Promise<void> {
  const changed = await prisma.ideaBranch.updateManyAndReturn({
    where: { uuid: { in: uuids }, prNumber: { not: null }, OR: [{ hostError: null }, { hostError: { not: code } }] },
    data: { hostError: code }, include: inRepository,
  });
  for (const row of changed) await updatePages(row);
}

type ReadOptions = { signal?: AbortSignal; checkedBefore?: Date };

/** Reads the matching pull requests of one connection. Returns false when there are none. */
async function readFromHost(companyUuid: string, hostId: string, matching: Prisma.IdeaBranchWhereInput, { signal, checkedBefore }: ReadOptions = {}): Promise<boolean> {
  const found = await prisma.ideaBranch.findMany({
    where: { AND: [matching, { companyUuid, prNumber: { not: null }, repository: { hostId } }] }, select: { uuid: true },
  });
  if (!found.length) return false;
  const uuids = found.map(({ uuid }) => uuid);
  const context = await getConnectionContext(companyUuid, hostId);
  if (!context) return true;
  if (!context.ok) {
    await markUnread(uuids, context.code);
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
  if (!rows.length) return true;
  const limit = AbortSignal.timeout(READ_LIMIT_MS);
  const results = await readGitHostPullRequests(
    context.provider,
    { token: context.token, signal: signal ? AbortSignal.any([signal, limit]) : limit },
    rows.map((row) => ({ repo: row.repository.repo, number: row.prNumber! })),
  );
  await noteReadResults(companyUuid, hostId, context.secret, results);
  for (const [index, row] of rows.entries()) {
    // For example an idea that was moved or deleted during the read. The next check reads the record again.
    await store(row, readAt, results[index]).catch((err) => log.warn({ err, branchUuid: row.uuid }, "Could not store a pull request status"));
  }
  return true;
}

async function readFromHosts(companyUuid: string, matching: Prisma.IdeaBranchWhereInput, options?: ReadOptions) {
  for (const hostId of await connectedGitHosts(companyUuid)) await readFromHost(companyUuid, hostId, matching, options);
}

/** Reads these records now. A merge is final, so a merged pull request is not read again. */
export const refreshBranches = (companyUuid: string, branchUuids: string[]): Promise<void> =>
  readFromHosts(companyUuid, { AND: [{ uuid: { in: branchUuids } }, hostStatusIsNot("merged")] });

/** Reads the records of an idea that were not checked a moment ago. Closed ones too: they can be opened again. */
export const refreshIdeaBranches = (companyUuid: string, ideaUuid: string): Promise<void> =>
  readFromHosts(companyUuid, { AND: [{ repository: { ideaUuid } }, hostStatusIsNot("merged")] }, { checkedBefore: new Date(Date.now() - RECHECK_AFTER_MS) });

function inBackground(refresh: Promise<void>) {
  refresh.catch((err) => log.error({ err }, "Could not refresh pull requests"));
}
/** These two don't wait: no page or tool waits for a Git host. */
export const startRefresh = (companyUuid: string, branchUuids: string[]) => inBackground(refreshBranches(companyUuid, branchUuids));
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

let running = false;

/** Reads every pull request that is not finished on its host, for all companies with a connection. Returns false when another tick is still running. */
export async function runPullRequestRefresh(): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    return await withRefreshLock(async (signal) => {
      const connections = await prisma.gitHostConnection.findMany({ select: { companyUuid: true, hostId: true } });
      for (const { companyUuid, hostId } of connections) {
        if (signal.aborted) return;
        await readFromHost(companyUuid, hostId, unfinished(), { signal })
          .then((hadWork) => hadWork ? undefined : recheckConnection(companyUuid, hostId, signal))
          .catch((err) => log.error({ err, companyUuid, hostId }, "Could not refresh the pull requests of a company"));
      }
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
