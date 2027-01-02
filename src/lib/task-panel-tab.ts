export const TASK_PANEL_TABS = ["overview", "activity"] as const;
export type TaskPanelTab = (typeof TASK_PANEL_TABS)[number];

export function isTaskPanelTab(value: unknown): value is TaskPanelTab {
  return typeof value === "string" && (TASK_PANEL_TABS as readonly string[]).includes(value);
}

/** The tab that `?tab=` names, else Overview. */
export function resolveTaskPanelTab(urlTab: string | null | undefined): TaskPanelTab {
  return isTaskPanelTab(urlTab) ? urlTab : "overview";
}

// What the event is about is on that tab. Without one, the panel opens on Overview.
const NOTIFICATION_TAB = new Map<string, TaskPanelTab>([
  ["comment_added", "activity"],
  ["mentioned", "activity"],
  ["task_unblocked", "activity"],
  ["task_waits_for_you", "overview"],
  // The request and its answer buttons are in the Overview tab.
  ["approval_requested", "overview"],
]);

/** Adds the tab a task notification should open, when the action has one. */
export function withTaskTab(path: string, action: string | undefined): string {
  const tab = action ? NOTIFICATION_TAB.get(action) : undefined;
  return tab ? `${path}?tab=${tab}` : path;
}

/** Task path for a notification, with the tab its event is on. */
export function taskNotificationPath(base: string, taskUuid: string, action: string | undefined): string {
  return withTaskTab(`${base}/tasks/${taskUuid}`, action);
}
