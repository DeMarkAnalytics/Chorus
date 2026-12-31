import type { PullRequestNews } from "@/services/pull-request-rules";

/** What the text of a notification for a person names. Its action says which text that is. */
export type NotificationDetails = {
  pullRequest: { repository: string; number: number; url: string | null };
  /** Of `pull_request_needs_work`: what is new. */
  news?: PullRequestNews[];
  /** With `checks_failed`: how many. */
  failedChecks?: number;
};
