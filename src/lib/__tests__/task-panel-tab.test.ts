// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  TASK_PANEL_TAB_STORAGE_KEY,
  readStoredTaskPanelTab,
  resolveTaskPanelTab,
  saveTaskPanelTab,
  taskNotificationPath,
  withTaskTab,
} from "../task-panel-tab";

describe("resolveTaskPanelTab", () => {
  it("prefers a valid ?tab= over the saved tab", () => {
    expect(resolveTaskPanelTab("activity", "overview")).toBe("activity");
    expect(resolveTaskPanelTab("overview", "activity")).toBe("overview");
  });
  it("falls back to the saved tab when ?tab= is missing or unknown", () => {
    expect(resolveTaskPanelTab(null, "activity")).toBe("activity");
    expect(resolveTaskPanelTab("proposal", "activity")).toBe("activity");
  });
  it("defaults to overview", () => {
    expect(resolveTaskPanelTab(undefined, null)).toBe("overview");
    expect(resolveTaskPanelTab("bogus", "bogus")).toBe("overview");
  });
});

describe("tab storage", () => {
  afterEach(() => window.localStorage.clear());

  it("round-trips under chorus.panel.tab.task", () => {
    saveTaskPanelTab("activity");
    expect(window.localStorage.getItem(TASK_PANEL_TAB_STORAGE_KEY)).toBe("activity");
    expect(TASK_PANEL_TAB_STORAGE_KEY).toBe("chorus.panel.tab.task");
    expect(readStoredTaskPanelTab()).toBe("activity");
  });
});

describe("taskNotificationPath", () => {
  it("opens comment and mention notifications on the Activity tab", () => {
    expect(taskNotificationPath("/projects/p", "t1", "comment_added")).toBe("/projects/p/tasks/t1?tab=activity");
    expect(taskNotificationPath("/projects/p", "t1", "mentioned")).toBe("/projects/p/tasks/t1?tab=activity");
  });
  it("opens an approval request on the Overview tab, where its answer buttons are", () => {
    expect(taskNotificationPath("/projects/p", "t1", "approval_requested")).toBe("/projects/p/tasks/t1?tab=overview");
  });
  it("adds the same tab to a task link that is already built", () => {
    expect(withTaskTab("/projects/p/tasks/t1", "approval_requested")).toBe("/projects/p/tasks/t1?tab=overview");
    expect(withTaskTab("/projects/p/tasks/t1", "task_to_verify")).toBe("/projects/p/tasks/t1");
  });
  it("leaves other task notifications on the default tab", () => {
    expect(taskNotificationPath("/projects/p", "t1", "task_assigned")).toBe("/projects/p/tasks/t1");
    expect(taskNotificationPath("/projects/p", "t1", "constructor")).toBe("/projects/p/tasks/t1");
    expect(taskNotificationPath("/projects/p", "t1", undefined)).toBe("/projects/p/tasks/t1");
  });
});
