import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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
          expect(completionPatch(previous, next), `${previous} -> ${next}`).toEqual(expected);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("accounts for every production Task update, including indirect data writes", () => {
    const writes: string[] = [];
    for (const root of ["src/services", "src/app", "src/lib"]) {
      for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/.test(path) || path.includes("__tests__")) continue;
        const source = readFileSync(join(root, path), "utf8");
        for (const match of source.matchAll(/\btask\s*\.\s*(update|updateMany|updateManyAndReturn|upsert)\s*\(/g)) {
          const functions = source.slice(0, match.index).matchAll(/function\s+(\w+)\s*\(/g);
          const name = Array.from(functions).at(-1)?.[1];
          writes.push(`${path} ${name} ${match[1]}`);
        }
      }
    }
    // Include non-status writes so a newly added call must be classified here.
    expect(writes.sort()).toEqual([
      "activity.service.ts createTaskAssignmentActivityInTx update", // activity pointer
      "agent-assignment-release.service.ts releaseAgentAssignments updateMany", // active only
      "idea.service.ts deleteIdea updateMany", // unlink
      "idea.service.ts moveIdea updateMany", // project only
      "proposal.service.ts closeDesignTasksInTx updateManyAndReturn", // stamp
      "proposal.service.ts deleteProposal updateMany", // unlink
      "proposal.service.ts revokeProposal updateMany", // preserve
      "proposal.service.ts revokeProposal updateMany", // stamp
      "task.service.ts claimTaskInTx update",
      "task.service.ts releaseTask update",
      "task.service.ts updateTask update",
    ]);
  });
});
