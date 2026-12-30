import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "../../public/agy-plugin/scripts/reminders.sh");

function reminder(
  options: { shared?: boolean; finished?: number; missing?: string[]; derivedStatus?: string; laterPassed?: boolean } = {},
): string {
  const {
    shared = true, finished = 1, missing = ["final_review"], derivedStatus = "in_progress", laterPassed = false,
  } = options;
  const task = {
    project: { uuid: "project" },
    proposalUuid: "proposal",
    delivery: shared ? { mode: "idea_branch", branch: "feat/first-set" } : { mode: "own_pr" },
  };
  const idea = {
    derivedStatus,
    reviewGroups: shared ? [
      { branch: "feat/first-set", tasks: { total: 1, finished }, missing },
      {
        branch: "feat/later-set",
        tasks: { total: 1, finished: laterPassed ? 1 : 0 },
        missing: laterPassed ? [] : ["final_review"],
      },
    ] : [],
  };

  return execFileSync("bash", ["-c", `
    source "$1"
    API=mock_api
    HAVE_JQ=1
    mock_api() {
      case "$2" in
        chorus_get_task) printf '%s' "$TASK_JSON" ;;
        chorus_get_proposal) printf '%s' '{"inputType":"idea","inputUuids":["idea"]}' ;;
        chorus_get_idea) printf '%s' "$IDEA_JSON" ;;
        chorus_list_tasks) printf '%s' '{"total":1,"tasks":[{"status":"done"}]}' ;;
        chorus_get_documents) printf '%s' '{"total":0,"documents":[]}' ;;
        *) return 1 ;;
      esac
    }
    reminder_verify_task task
  `, "agy-review-test", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      CHORUS_ENABLE_CODE_REVIEWER: "true",
      CHORUS_ENABLE_OPENSPEC: "false",
      TASK_JSON: JSON.stringify(task),
      IDEA_JSON: JSON.stringify(idea),
    },
  });
}

describe("Antigravity post-verification review reminder", () => {
  it("requests the finished group while its successor waits and defers the completion report", () => {
    const output = reminder();
    expect(output).toContain("targetUuid=idea, and branch=feat/first-set");
    expect(output).toContain("chorus_record_final_review");
    expect(output).toContain("canLeaveDraft");
    expect(output).not.toContain("Idea-Completion Report Trigger");
  });

  it("skips the gateway if the verified task's group is unfinished or has passed review", () => {
    expect(reminder({ finished: 0 })).not.toContain("Code-Review Gateway Trigger");
    expect(reminder({ missing: [], derivedStatus: "done" })).not.toContain("Code-Review Gateway Trigger");
  });

  it("permits the completion report after every group passes on its current head", () => {
    const completed = { derivedStatus: "done", laterPassed: true };
    expect(reminder({ ...completed, missing: [] })).toContain("Idea-Completion Report Trigger");
    expect(reminder({ ...completed, missing: ["new_commits"] })).not.toContain("Idea-Completion Report Trigger");
  });

  it("keeps the whole-Idea reminder and completion report for per-task pull requests", () => {
    const output = reminder({ shared: false, derivedStatus: "done" });
    expect(output).toContain("request the whole-Idea code review");
    expect(output).toContain("Idea-Completion Report Trigger");
    expect(output).not.toContain("branch=");
  });
});
