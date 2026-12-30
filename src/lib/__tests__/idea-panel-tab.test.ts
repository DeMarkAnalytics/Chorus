import { describe, expect, it } from "vitest";
import { ideaNotificationPath } from "@/lib/idea-panel-tab";

describe("ideaNotificationPath", () => {
  it.each(["task_set_can_start", "task_set_pr_closed"])("opens the Overview tab with the sets in view for %s", (action) => {
    expect(ideaNotificationPath("/projects/p1", "i1", action)).toBe("/projects/p1/dashboard?panel=i1&tab=overview#sets");
  });

  it.each(["comment_added", "mentioned", undefined])("leaves the tab to the panel for %s", (action) => {
    expect(ideaNotificationPath("/projects/p1", "i1", action)).toBe("/projects/p1/dashboard?panel=i1");
  });
});
