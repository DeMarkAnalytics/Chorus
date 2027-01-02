import { describe, expect, it } from "vitest";
import { ACTIVITY_ACTIONS, activityAction, activityDot, activityEntity } from "@/lib/activity-text";
import { kindTag } from "@/lib/kind-tag";

// The rows "Activity verb" of the color table.
const GOOD_RESULT = ["created", "document_created", "task_created", "approved", "unblocked", "branch_recorded", "pull_request_merged", "at_job_ran", "approval_answered"];
const PERSON_ACTS = ["approval_requested", "at_job_missed", "design_waived", "blocked", "block_changed"];
const REFUSED = ["rejected", "design_snapshot_failed"];

describe("the color of an action in Activity", () => {
  it.each(GOOD_RESULT)("%s is a good result", (action) => expect(activityAction(action).color).toBe("text-success-text"));
  it.each(PERSON_ACTS)("%s needs a person", (action) => expect(activityAction(action).color).toBe("text-warning-text"));
  it.each(REFUSED)("%s is a refusal or a failure", (action) => expect(activityAction(action).color).toBe("text-error-text"));
  it("completed has the color of Done", () => expect(activityAction("completed").color).toBe("text-status-done-text"));

  it("every other action is a change, also claimed and one without a text of its own", () => {
    const named = new Set([...GOOD_RESULT, ...PERSON_ACTS, ...REFUSED, "completed"]);
    const others = Object.keys(ACTIVITY_ACTIONS).filter((action) => !named.has(action));
    expect(others).toContain("claimed");
    expect(others.length).toBeGreaterThan(40);
    for (const action of [...others, "not_a_stored_action"]) expect(activityAction(action).color, action).toBe("text-info-text");
  });

  it("gives the dot of the task panel the role of the text", () => {
    for (const action of [...Object.keys(ACTIVITY_ACTIONS), "not_a_stored_action"]) {
      expect(activityDot(action), action).toBe(activityAction(action).color.replace(/^text-/, "bg-"));
    }
  });

  it("gives an older row of a finished task the dot of completed", () => {
    expect(activityDot("task_completed")).toBe("bg-status-done-text");
  });

  it("names no color of its own", () => {
    const roles = new Set(Object.values(ACTIVITY_ACTIONS).flatMap(({ color, dot }) => [color, dot]));
    expect([...roles].sort()).toEqual([
      "bg-error-text", "bg-info-text", "bg-status-done-text", "bg-success-text", "bg-warning-text",
      "text-error-text", "text-info-text", "text-status-done-text", "text-success-text", "text-warning-text",
    ]);
  });
});

describe("the kind of item after an action", () => {
  it.each(["idea", "proposal", "task", "document"])("%s is the tag of its kind", (kind) => {
    expect(activityEntity(kind).color).toBe(kindTag(kind));
  });

  it.each(["project", "project_group", "something_else"])("%s has no kind color", (kind) => {
    expect(activityEntity(kind).color).toBe(kindTag(null));
  });
});
