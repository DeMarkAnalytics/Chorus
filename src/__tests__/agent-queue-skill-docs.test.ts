import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { joinAgySkill } from "./helpers/agy-skill";

// Every shipped copy of the develop skill tells agents in the same words how to use the queue.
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
const findAndClaim = (file: string) => /### Step 2: Find Work\n[\s\S]*?(?=\n### Step 4)/.exec(read(file))?.[0];
const canonical = findAndClaim(surfaces[0][1]);

describe("agent queue in the skills", () => {
  it.each([
    "If you were woken for a task that is yours, do that task. If a message only mentions you on a task, do what it asks, and claim the task only if told to.",
    "This is the intended order.",
    "take the first `nextUp` entry with `ready: true`, `queued: false`, and `pinnedTo` either `null` or your own machine and folder",
    "If there is no such entry, say so and do not start a task.",
    "**To report what is next or what you wait on**, use the queue.",
    "An unfinished dependency, a blocked flag, an open question or approval request, or lack of edit access can make `ready` false.",
    "A mention alone leaves readiness unchanged.",
    "Skip the claim when the task has the status `assigned` and is yours. Claiming it again removes its pin.",
  ])("says: %s", (rule) => {
    expect(canonical).toContain(rule);
  });

  it.each(surfaces)("%s has the same steps and names the tool in its overview", (_name, develop, overview) => {
    expect(findAndClaim(develop)).toBe(canonical);
    expect(read(overview)).toContain("| `chorus_get_my_queue` |");
    expect(read(overview)).toMatch(/^\| `chorus_get_unblocked_tasks` \| .*Leaves out tasks with an open question or approval request\./m);
    const yolo = develop.replace(/develop(?=(-chorus)?\/SKILL\.md$)/, "yolo");
    expect(read(yolo)).toContain("Open questions and approval requests can leave this list empty. Check for pending answers before escalating.");
    expect(read(overview)).toMatch(/^\*\*Affected tools\*\*: .*`chorus_get_my_queue`/m);
  });
});
