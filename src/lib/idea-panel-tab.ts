// Which tab of the idea panel a notification about an idea opens.

/** Events that the Overview tab shows: there the sets of the idea say which one can start and which pull request a set waits for. */
const OVERVIEW_ACTIONS = new Set(["task_set_can_start", "task_set_pr_closed"]);

/** The end of a link about the sets of an idea. The Sets section of the idea's page comes into view for it. */
export const SETS_ANCHOR = "#sets";

/** The idea's page on the Overview tab, with its sets in view. `base` is the project's path. */
export function ideaSetsPath(base: string, ideaUuid: string): string {
  return `${base}/dashboard?panel=${ideaUuid}&tab=overview${SETS_ANCHOR}`;
}

/** Idea path for a notification, with the tab its event is on. Without a tab the panel opens the one for the idea's stage. */
export function ideaNotificationPath(base: string, ideaUuid: string, action: string | undefined): string {
  return action && OVERVIEW_ACTIONS.has(action) ? ideaSetsPath(base, ideaUuid) : `${base}/dashboard?panel=${ideaUuid}`;
}
