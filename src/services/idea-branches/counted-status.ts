// Which status of a pull request counts for a set that waits and for its review state. Not `shownStatus`: that also shows a report while the host only failed for a moment.
import type { GitHostReadError } from "@/services/git-hosts/connection.service";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import type { StatusRow } from "./shown-status";

export type CountedStatus = PullRequestStatus | "unknown";
type CountedRow = Omit<StatusRow, "prNumber" | "reportedByType" | "reportedByUuid">;

/** Chorus can't read the host until a person changes something, so a report has to be enough. The other errors pass by themselves. */
const LASTING_ERRORS: ReadonlySet<string> = new Set<GitHostReadError | "not_connected">(["not_connected", "no_access", "auth", "token_unreadable"]);

/** Whose facts count: the host's last answer, or the report of an agent or person. `connected`: the company has a connection to the record's host. */
export function countedSource(
  { hostStatus, hostReadAt, hostError, reportedAt }: Omit<CountedRow, "reportedStatus">, { connected }: { connected: boolean },
): "host" | "report" {
  if (hostStatus === "merged" || (connected && (hostError === null || !LASTING_ERRORS.has(hostError)))) return "host";
  return (reportedAt?.getTime() ?? 0) > (hostReadAt?.getTime() ?? 0) ? "report" : "host";
}

export function countedStatus(row: CountedRow, options: { connected: boolean }): CountedStatus {
  const status = countedSource(row, options) === "host" ? row.hostStatus : row.reportedStatus;
  return (status ?? "unknown") as CountedStatus;
}
