import { describe, expect, it } from "vitest";
import { resolveTaskPanelTab, taskNotificationPath, withTaskTab } from "../task-panel-tab";

describe("resolveTaskPanelTab", () => {
  it.each(["overview", "activity"])("opens the tab that ?tab=%s names", (tab) => {
    expect(resolveTaskPanelTab(tab)).toBe(tab);
  });
  it.each([undefined, null, "", "proposal", "Activity"])("opens Overview when ?tab= is %j", (tab) => {
    expect(resolveTaskPanelTab(tab)).toBe("overview");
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
  it("names no tab for other task notifications", () => {
    expect(taskNotificationPath("/projects/p", "t1", "task_assigned")).toBe("/projects/p/tasks/t1");
    expect(taskNotificationPath("/projects/p", "t1", "constructor")).toBe("/projects/p/tasks/t1");
    expect(taskNotificationPath("/projects/p", "t1", undefined)).toBe("/projects/p/tasks/t1");
  });
});
