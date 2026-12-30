// Which status of a pull request counts when a set waits for it. Not `shownStatus`: that also shows a report while the host only failed for a moment.
import type { GitHostReadError } from "@/services/git-hosts/connection.service";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import type { StatusRow } from "./shown-status";

export type CountedStatus = PullRequestStatus | "unknown";

/** Chorus can't read the host until a person changes something, so a report has to be enough. The other errors pass by themselves. */
const LASTING_ERRORS: ReadonlySet<string> = new Set<GitHostReadError | "not_connected">(["not_connected", "no_access", "auth", "token_unreadable"]);

/** `connected`: the company has a connection to the record's host. */
export function countedStatus(
  { hostStatus, hostReadAt, hostError, reportedStatus, reportedAt }: Omit<StatusRow, "prNumber" | "reportedByType" | "reportedByUuid">,
  { connected }: { connected: boolean },
): CountedStatus {
  let status = hostStatus;
  if (hostStatus !== "merged" && (!connected || (hostError !== null && LASTING_ERRORS.has(hostError)))) {
    if ((reportedAt?.getTime() ?? 0) > (hostReadAt?.getTime() ?? 0)) status = reportedStatus;
  }
  return (status ?? "unknown") as CountedStatus;
}
