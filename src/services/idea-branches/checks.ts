// Reads the checks of the newest commit of each open pull request. Only the timer does this: the host's request limit is per hour.
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@/generated/prisma/client";
import { didUpdate } from "@/lib/conditional-update";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getConnectionContext, noteMissingPermissions } from "@/services/git-hosts/connection.service";
import { readGitHostChecks, type CommitChecksResult } from "@/services/git-hosts/provider";
import { inRepository, updateRecordPages } from "./change";

const log = logger.child({ module: "pull-request-checks" });

/**
 * Commits per pass. Two requests per commit and 20 passes are 2,200 per hour. One host allows 5,000, half of them should stay free,
 * and a provider can need more requests to read the pull requests.
 */
export const CHECKS_PER_PASS = 55;
export const FINISHED_RECHECK_MS = 30 * 60_000;
const READ_LIMIT_MS = 60_000;
const DEFAULT_PAUSE_MS = 60_000;

/** Until when a connection's checks are not read after a rate limit. Only the checks: they can have a limit of their own. */
const pauses = new Map<string, Date>();

function isPaused(key: string): boolean {
  const until = pauses.get(key);
  if (until && until > new Date()) return true;
  pauses.delete(key);
  return false;
}

/** Everything but a finished result that is about the newest commit and still fresh. */
const isDue = (): Prisma.IdeaBranchWhereInput => ({ OR: [
  { checksState: null }, { checksState: { notIn: ["passed", "failed"] } },
  { NOT: { checksSha: { equals: prisma.ideaBranch.fields.headSha } } },
  { checksError: { not: null } },
  { checksReadAt: { lt: new Date(Date.now() - FINISHED_RECHECK_MS) } },
] });

type Row = Prisma.IdeaBranchGetPayload<{ include: typeof inRepository }>;

/** Stores one result, unless the pull request got a newer commit or was corrected since. */
async function store(row: Row, sha: string, readAt: Date, result: CommitChecksResult): Promise<void> {
  const shown = result.ok
    ? { checksSha: sha, checksState: result.state, checksFailed: result.failed, checksError: null }
    : { checksError: result.code };
  // After these two the rest was not asked about, so it keeps its place in the order.
  const wasAsked = result.ok || (result.code !== "rate_limited" && result.code !== "auth");
  const isStored = await didUpdate(prisma.ideaBranch.update({
    where: { uuid: row.uuid, prNumber: row.prNumber, headSha: sha }, data: { ...shown, ...(wasAsked && { checksReadAt: readAt }) }, select: { uuid: true },
  }));
  if (isStored && Object.entries(shown).some(([key, value]) => !isDeepStrictEqual(value, row[key as keyof Row]))) await updateRecordPages(row);
}

/** One pass for one connection: the commits that waited longest, at most CHECKS_PER_PASS. */
export async function refreshChecks(companyUuid: string, hostId: string, signal: AbortSignal): Promise<void> {
  const context = await getConnectionContext(companyUuid, hostId);
  if (!context?.ok || !context.provider.readChecks) return;
  const { provider, token, secret, missingPermissions } = context;
  const pauseKey = JSON.stringify([companyUuid, hostId, secret]);
  if (isPaused(pauseKey)) return;

  const rows = await prisma.ideaBranch.findMany({
    where: {
      companyUuid, prNumber: { not: null }, repository: { hostId }, headSha: { not: null }, hostStatus: { in: ["draft", "open", "approved"] },
      // A repository that can't be read would look like a missing permission.
      hostError: null,
      // While a permission is missing, all are read, so that one pass can tell that it was granted.
      ...(!missingPermissions.length && isDue()),
    },
    orderBy: [{ checksReadAt: { sort: "asc", nulls: "first" } }, { uuid: "asc" }], include: inRepository,
  });
  // Several ideas can record the same pull request.
  const commits = new Map<string, { repo: string; sha: string; rows: Row[] }>();
  for (const row of rows) {
    const { repo } = row.repository;
    const sha = row.headSha!;
    const key = `${repo.toLowerCase()} ${sha}`;
    const known = commits.get(key);
    if (known) known.rows.push(row);
    else if (commits.size < CHECKS_PER_PASS) commits.set(key, { repo, sha, rows: [row] });
  }
  if (!commits.size) return;

  const asked = [...commits.values()];
  const results = await readGitHostChecks(provider, { token, signal: AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)]) }, asked.map(({ repo, sha }) => ({ repo, sha })));
  // Another server may be reading by now.
  if (!results || signal.aborted) return;

  const limited = results.find((result) => !result.ok && result.code === "rate_limited");
  if (limited) pauses.set(pauseKey, ("retryAt" in limited && limited.retryAt) || new Date(Date.now() + DEFAULT_PAUSE_MS));
  const told = results.flatMap((result) => (result.ok || result.code === "no_permission" ? [result.missingPermissions] : []));
  const missing = [...new Set(told.flat())].sort();
  if (told.length && !isDeepStrictEqual(missing, [...missingPermissions].sort())) await noteMissingPermissions(companyUuid, hostId, secret, missing);

  const readAt = new Date();
  for (const [index, { sha, rows }] of asked.entries()) {
    for (const row of rows) {
      await store(row, sha, readAt, results[index]).catch((err) => log.warn({ err, branchUuid: row.uuid }, "Could not store the checks of a pull request"));
    }
  }
}
