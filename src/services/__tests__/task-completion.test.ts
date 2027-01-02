import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLEAR_TASK_BLOCK } from "../task-block-fields";
import { completionPatch } from "../task-completion";

describe("completionPatch", () => {
  it("timestamps only crossings of the finished boundary", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    vi.useFakeTimers({ now });
    try {
      const active = ["open", "assigned", "in_progress", "to_verify"];
      const finished = ["done", "closed"];
      for (const previous of [...active, ...finished]) {
        for (const next of [...active, ...finished]) {
          const expected = active.includes(previous) === active.includes(next)
            ? {}
            : { completedAt: active.includes(next) ? null : now };
          expect(completionPatch(previous, next), `${previous} -> ${next}`).toEqual({
            ...expected, ...(finished.includes(next) && CLEAR_TASK_BLOCK),
          });
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("accounts for every production Task update, including indirect data writes", () => {
    const writes: string[] = [];
    for (const path of readdirSync("src", { recursive: true, encoding: "utf8" })) {
      const file = path.split(sep).join("/");
      if (!/\.tsx?$/.test(file) || /(^|\/)(generated|__tests__|__mocks__|__test-utils__)\//.test(file)) continue;
      const source = readFileSync(join("src", path), "utf8");
      for (const match of source.matchAll(/\btask\s*\.\s*(update|updateMany|updateManyAndReturn|upsert)\s*\(/g)) {
        const functions = source.slice(0, match.index).matchAll(/function\s+(\w+)\s*\(/g);
        const name = Array.from(functions).at(-1)?.[1];
        writes.push(`${file} ${name} ${match[1]}`);
      }
    }
    // Include non-status writes so a newly added call must be classified here.
    expect(writes.sort()).toEqual([
      "services/activity.service.ts createTaskAssignmentActivityInTx update", // activity pointer
      "services/agent-assignment-release.service.ts releaseAgentAssignments update", // active only
      "services/idea.service.ts deleteIdea updateMany", // unlink
      "services/idea.service.ts moveIdea updateMany", // project only
      "services/proposal.service.ts closeDesignTasksInTx updateManyAndReturn", // stamp
      "services/proposal.service.ts deleteProposal updateMany", // unlink
      "services/proposal.service.ts revokeProposal updateMany", // preserve
      "services/proposal.service.ts revokeProposal updateMany", // stamp
      "services/pull-request-wait-settle.service.ts settleTask updateMany", // told mark only
      "services/pull-request-wait-settle.service.ts tellClosed update", // told mark only
      "services/pull-request-wait-settle.service.ts tellClosed updateMany", // told mark only
      "services/task-block.service.ts clearBlock update",
      "services/task-block.service.ts setTaskBlock update",
      "services/task-handoff.service.ts handoffTask update", // active only: in_progress to assigned
      "services/task-handoff.service.ts releaseInProgressTask update", // active only: in_progress to open
      "services/task-set-change.service.ts applyTaskSetAnswer updateMany", // set only
      "services/task-set-change.service.ts moveTaskToSet update", // set only
      "services/task.service.ts applyTaskUpdate update",
      "services/task.service.ts claimTaskInTx update",
      "services/task.service.ts releaseTask update",
    ]);
  });
});
