import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TASK_BLOCK_REASON_MAX } from "@/lib/task-block";
import { TOOL_PERMISSIONS, TOOL_PROJECT_ACCESS_OVERRIDES } from "@/mcp/tools/permission-map";
import { parsePullRequestLink } from "@/services/pull-request-wait.service";
import { taskBlockInput } from "@/services/task-block.service";
import { joinAgySkill } from "./helpers/agy-skill";

// Every shipped copy of the develop skill tells agents in the same words when to flag a task as blocked,
// and what it says about the tool agrees with the tool's own input.
const root = path.resolve(__dirname, "../..");
const read = (file: string) => joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));

const surfaces = [
  ["Standalone", "public/skill/develop-chorus/SKILL.md", "public/skill/chorus/SKILL.md"],
  ["Claude Code", "public/chorus-plugin/skills/develop/SKILL.md", "public/chorus-plugin/skills/chorus/SKILL.md"],
  ["Codex/TRAE", "plugins/chorus/skills/develop/SKILL.md", "plugins/chorus/skills/chorus/SKILL.md"],
  ["OpenClaw", "packages/openclaw-plugin/skills/develop/SKILL.md", "packages/openclaw-plugin/skills/chorus/SKILL.md"],
  ["Kiro", "public/kiro-plugin/.kiro/skills/chorus-develop/SKILL.md", "public/kiro-plugin/.kiro/steering/chorus.md"],
  ["Pi", "packages/chorus-pi/skills/develop/SKILL.md", "packages/chorus-pi/skills/chorus/SKILL.md"],
  ["dsh", "packages/chorus-dsh/skills/develop-chorus/SKILL.md", "packages/chorus-dsh/skills/chorus/SKILL.md"],
  ["Hermes", "packages/chorus-hermes/chorus/skills/develop/SKILL.md", "packages/chorus-hermes/chorus/skills/chorus/SKILL.md"],
  ["agy", "public/agy-plugin/skills/chorus-develop/SKILL.md", "public/agy-plugin/skills/chorus/SKILL.md"],
];

const HEADING = "## Blocked by Something Outside Chorus";
const section = (file: string) => new RegExp(`${HEADING}\\n[\\s\\S]*?(?=\\n---\\n\\n## When to Release a Task\\n)`).exec(read(file))?.[0];
const line = (file: string, start: string) => read(file).split("\n").filter((text) => text.startsWith(start));
const canonical = section(surfaces[0][1]);

const TOOL_ROW = "| `chorus_set_task_block` | Flag a task as blocked by something outside Chorus, change the flag, or clear it |";
const START_NOTE = `> **Blocked flag**: The call is also rejected when the task is flagged as blocked, with the reason. Wait for a wake. It can come when the flag clears or when a person uses "Start anyway" on a task blocked only by its flag. See "Blocked by Something Outside Chorus".`;
const TIP = `- If the task waits for something outside Chorus, flag it as blocked (see "Blocked by Something Outside Chorus"). If you can't complete it, add a comment and consider releasing it`;
const OVERVIEW_ROW = "| `chorus_set_task_block` | Flag a task as blocked by something outside Chorus (`block: { reason, waitingOn?, until?, pullRequest? }`), or clear the flag (`block: null`). Needs `task:write`. When to use it: see the develop skill |";
const OVERVIEW_NOTE = "**Blocked flag** — `chorus_get_task` returns a task's flag as `block`, and `chorus_list_tasks` marks a flagged task with `blocked: true`. `chorus_get_available_tasks` and `chorus_get_unblocked_tasks` leave flagged tasks out, and an agent can't start one.";

describe("blocked flag in the skills", () => {
  it.each([
    "**Flag a task when it waits for something Chorus can't see:** a review elsewhere, a rate limit, a fix by someone else. Say in the reason what has to happen.",
    "**Don't use it** for unfinished dependencies, open questions, approval requests or the review of the task. Chorus knows those.",
    "**Set an end time when it is known** (`until`: an ISO 8601 time in the future, with a time zone). The flag clears itself at that time.",
    "**Name a person or agent only when they have to act** (`waitingOn`, with the `type` `user` or `agent`), because naming tells them.",
    "Each call replaces the whole flag: a `waitingOn`, `until` or `pullRequest` that you leave out is removed.",
    "**Clear the flag when the wait is over:**",
    "**After a wake that says the task was unblocked,** check that the wait is really over, and set the flag again if not.",
    "the move from `open` or `assigned` to `in_progress` is refused with the reason, who the task waits for and the end time",
    "- If a person uses \"Start anyway\" on a task blocked only by its flag, Chorus wakes the assigned agent and keeps the flag set. The agent can work on the task.",
    "the agent that has the task is woken if the task is `assigned` or `in_progress`. Clearing the flag of your own task doesn't wake you.",
    "**When it is merged,** Chorus clears the flag and wakes you.",
    "**When it is closed without a merge,** the flag stays, and Chorus tells you and whoever set the flag first, once.",
    "**When the answer has `waitsForReport: true`** in `pullRequest`, Chorus can't read this pull request, but an agent or a person reports its status.",
    "**Not for your own pull request.** Step 5.2 says how to follow that one, also when Chorus doesn't watch it.",
    "| The link is not a pull request on a Git host that Chorus knows | Correct a wrong link. For a pull request on another Git host, flag the task without `pullRequest`, name the pull request in the reason, set an end time and look at it yourself |",
    "| The pull request is already merged | Go on with the task, there is nothing to wait for |",
    "| The Git host can't find it, or the workspace's token can't read it | Check the link. If it is right, flag the task without `pullRequest`",
    "| The workspace has no working connection to the Git host, and no agent reports the pull request's status | The same: a flag without `pullRequest`, with an end time |",
    "The tool needs `task:write` and Editor access to the task's project.",
    "If you can't call `chorus_set_task_block`, write the wait in a comment on the task instead.",
    "That is so on an older server, and for a worker whose tool list leaves the tool out.",
    "Such a worker also tells the agent that dispatched it, which can set the flag.",
  ])("says: %s", (rule) => {
    expect(canonical).toContain(rule);
  });

  it("shows calls that the tool accepts", () => {
    const calls = [...canonical!.matchAll(/chorus_set_task_block\((\{[\s\S]*?\})\)\n/g)].map((match) =>
      // The skills write calls as JavaScript, with a placeholder for each UUID.
      new Function(`return ${match[1]}`)() as { taskUuid: string; block: { waitingOn?: { uuid: string } } | null },
    );
    expect(calls).toHaveLength(3);
    const [set, clear, wait] = calls;
    expect(Object.keys(set).sort()).toEqual(["block", "taskUuid"]);
    expect(set.block!.waitingOn!.uuid).toBe("<user-uuid>");
    const block = { ...set.block, waitingOn: { ...set.block!.waitingOn, uuid: "00000000-0000-4000-8000-000000000000" } };
    expect(taskBlockInput.strict().safeParse(block).success).toBe(true);
    expect(taskBlockInput.strict().safeParse(wait.block).success).toBe(true);
    expect(parsePullRequestLink((wait.block as unknown as { pullRequest: string }).pullRequest)).toMatchObject({ repo: "acme/billing", number: 42 });
    expect(clear).toEqual({ taskUuid: "<task-uuid>", block: null });
  });

  it("names the limits and the permission that the tool has", () => {
    expect(canonical).toContain(`\`reason\` is required and has at most ${TASK_BLOCK_REASON_MAX} characters. \`waitingOn\`, \`until\` and \`pullRequest\` are optional.`);
    expect(taskBlockInput.safeParse({ reason: "x".repeat(TASK_BLOCK_REASON_MAX) }).success).toBe(true);
    expect(taskBlockInput.safeParse({ reason: "x".repeat(TASK_BLOCK_REASON_MAX + 1) }).success).toBe(false);
    expect(taskBlockInput.safeParse({ reason: "x", until: "2027-03-02T09:00:00" }).success).toBe(false);
    expect(TOOL_PERMISSIONS.chorus_set_task_block).toBe("task:write");
    expect(TOOL_PROJECT_ACCESS_OVERRIDES.chorus_set_task_block.required).toBe("editor");
  });

  it.each(surfaces)("%s has the same section, and its other lines name the tool", (_name, develop, overview) => {
    expect(section(develop)).toBe(canonical);
    expect(read(develop).split(HEADING)).toHaveLength(2);
    expect(line(develop, "| `chorus_set_task_block` |")).toEqual([TOOL_ROW]);
    expect(line(develop, "> **Blocked flag**")).toEqual([START_NOTE]);
    expect(line(develop, "- If the task waits for something outside Chorus")).toEqual([TIP]);
    expect(read(develop)).not.toMatch(/^- If blocked,/m);
    expect(line(overview, "| `chorus_set_task_block` |")).toEqual([OVERVIEW_ROW]);
    expect(line(overview, "**Blocked flag**")).toEqual([OVERVIEW_NOTE]);
  });

  // The dsh overview has no table of tools by preset.
  it.each(surfaces.filter(([name]) => name !== "dsh"))("%s lists the tool under task:write", (_name, _develop, overview) => {
    const rows = line(overview, "| `chorus_claim_task` / ");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/ \/ `chorus_set_task_block` \/ .* \| `task:write` \|/);
  });
});
