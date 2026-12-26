import type { GitHostReadError } from "@/services/git-hosts/connection.service";
import type { PullRequestStatus } from "@/services/git-hosts/provider";

export interface StatusRow {
  prNumber: number | null;
  reportedStatus: string | null;
  reportedByType: string | null;
  reportedByUuid: string | null;
  reportedAt: Date | null;
  hostStatus: string | null;
  hostReadAt: Date | null;
  hostError: string | null;
}

export interface ShownStatus {
  /** null: no pull request, or its status is not known yet. */
  status: PullRequestStatus | null;
  source: "host" | "report" | null;
  /** When the status was read or reported (ISO 8601). */
  at: string | null;
  /** Who reported it; null for a status read from the host. */
  by: { type: string; uuid: string } | null;
  /** Why the host's own status can't be read now. */
  problem: GitHostReadError | "not_connected" | null;
}

const NOTHING = { status: null, source: null, at: null, by: null };

/** The status of a record as every tool, route and screen shows it. `connected`: the company has a connection to the record's host. */
export function shownStatus(row: StatusRow, { connected }: { connected: boolean }): ShownStatus {
  if (row.prNumber === null) return { ...NOTHING, problem: null };
  const host = row.hostStatus === null ? null : {
    status: row.hostStatus as PullRequestStatus, source: "host" as const, at: row.hostReadAt?.toISOString() ?? null, by: null,
  };
  const report = row.reportedStatus === null ? null : {
    status: row.reportedStatus as PullRequestStatus, source: "report" as const, at: row.reportedAt?.toISOString() ?? null,
    by: row.reportedByType && row.reportedByUuid ? { type: row.reportedByType, uuid: row.reportedByUuid } : null,
  };
  // A merge is final, so nothing is left to read.
  if (host?.status === "merged") return { ...host, problem: null };
  if (!connected) return { ...(report ?? host ?? NOTHING), problem: "not_connected" };
  if (row.hostError === null) return { ...(host ?? report ?? NOTHING), problem: null };
  const reportIsNewer = (row.reportedAt?.getTime() ?? 0) > (row.hostReadAt?.getTime() ?? 0);
  return { ...((reportIsNewer ? report : host) ?? host ?? report ?? NOTHING), problem: row.hostError as GitHostReadError };
}

/** Finished work: the pull request is merged or closed. For display and for choosing a record, not for deciding what to read from the host. */
export const isFinished = ({ status }: Pick<ShownStatus, "status">): boolean => status === "merged" || status === "closed";
