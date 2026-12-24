export const TASK_PANEL_TABS = ["overview", "activity"] as const;
export type TaskPanelTab = (typeof TASK_PANEL_TABS)[number];

export const TASK_PANEL_TAB_STORAGE_KEY = "chorus.panel.tab.task";

export function isTaskPanelTab(value: unknown): value is TaskPanelTab {
  return typeof value === "string" && (TASK_PANEL_TABS as readonly string[]).includes(value);
}

/** Precedence: `?tab=` from the URL, then the saved last tab, then Overview. */
export function resolveTaskPanelTab(urlTab: string | null | undefined, storedTab: string | null | undefined): TaskPanelTab {
  if (isTaskPanelTab(urlTab)) return urlTab;
  if (isTaskPanelTab(storedTab)) return storedTab;
  return "overview";
}

export function readStoredTaskPanelTab(): string | null {
  try {
    return window.localStorage.getItem(TASK_PANEL_TAB_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveTaskPanelTab(tab: TaskPanelTab): void {
  try {
    window.localStorage.setItem(TASK_PANEL_TAB_STORAGE_KEY, tab);
  } catch {
    // Storage unavailable (private mode, quota); the tab still switches.
  }
}

// What the event is about is on that tab. Without one, the panel opens on the last tab used.
const NOTIFICATION_TAB = new Map<string, TaskPanelTab>([
  ["comment_added", "activity"],
  ["mentioned", "activity"],
  // The request and its answer buttons are in the Overview tab.
  ["approval_requested", "overview"],
]);

/**
 * Adds the tab a link to a task should open for this kind of event. Comments and mentions are
 * on Activity, an approval request is on Overview; for the rest the link keeps the last tab used.
 */
export function withTaskTab(path: string, action: string | undefined): string {
  const tab = action ? NOTIFICATION_TAB.get(action) : undefined;
  return tab ? `${path}?tab=${tab}` : path;
}

/** Task path for a notification, with the tab its event is on. */
export function taskNotificationPath(base: string, taskUuid: string, action: string | undefined): string {
  return withTaskTab(`${base}/tasks/${taskUuid}`, action);
}
