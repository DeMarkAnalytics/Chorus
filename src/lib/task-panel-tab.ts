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

const ACTIVITY_TAB_ACTIONS = new Set(["comment_added", "mentioned"]);

/** Task path for a notification; comment and mention notifications open the Activity tab. */
export function taskNotificationPath(base: string, taskUuid: string, action: string | undefined): string {
  const path = `${base}/tasks/${taskUuid}`;
  return action && ACTIVITY_TAB_ACTIONS.has(action) ? `${path}?tab=activity` : path;
}
