import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PullRequestNews } from "@/services/pull-request-rules";
import type { WatchStatus } from "@/services/pull-request-watch.service";
import { joinAgySkill } from "./helpers/agy-skill";
import { deliverySection } from "./helpers/delivery-section";

// An agent stops checking its pull request only when the skill it reads says so. Every shipped copy has the same rule.
const root = path.resolve(__dirname, "../..");
const read = (file: string) => joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));

const surfaces = [
  ["Standalone", "public/skill", "", "-chorus"],
  ["Claude Code", "public/chorus-plugin/skills", "", ""],
  ["Codex/TRAE", "plugins/chorus/skills", "", ""],
  ["OpenClaw", "packages/openclaw-plugin/skills", "", ""],
  ["Kiro", "public/kiro-plugin/.kiro/skills", "chorus-", ""],
  ["Pi", "packages/chorus-pi/skills", "", ""],
  ["dsh", "packages/chorus-dsh/skills", "", "-chorus"],
  ["Hermes", "packages/chorus-hermes/chorus/skills", "", ""],
  ["agy", "public/agy-plugin/skills", "chorus-", ""],
];
const skill = ([, dir, prefix, suffix]: string[], name: string) => read(`${dir}/${prefix}${name}${suffix}/SKILL.md`);

const RULE =
  "**Record the pull request, look at `watch.active` in the answer, and end the turn.** When it is `true`, Chorus wakes the agents named in " +
  "`watch.wakes` when the pull request needs them, so never wait in a loop for a review, for checks or for a merge. When it is `false` with a " +
  "`watch.reason`, or the answer has no `watch` (an older server), Chorus doesn't watch the pull request: do what `next` says, and check the " +
  "pull request yourself.";
const HEADING = "### Step 5.2: Let Chorus Watch the Pull Request\n";
const BLOCKED = "Blocked by Something Outside Chorus";

/** The step, from its heading up to the next one. "" unless the heading is there once. */
function watchStep(text: string): string {
  const parts = text.split(HEADING);
  return parts.length === 2 ? parts[1].split(/^### /m)[0] : "";
}
const lineWith = (text: string, start: string) => text.split("\n").filter((line) => line.startsWith(start));
const canonical = watchStep(skill(surfaces[0], "develop"));
const inOrchestrate = lineWith(skill(surfaces[0], "orchestrate"), "- **Don't wait in a loop for a pull request.**");
const inYolo = lineWith(skill(surfaces[0], "yolo"), "**Pull requests.**");

// Typed by the service, so a new reason or a new kind of news doesn't compile until the skills name it.
const REASONS: Record<NonNullable<WatchStatus["reason"]>, true> = {
  not_connected: true, no_access: true, token_refused: true, no_pull_request: true, not_read_yet: true,
};
const NEWS: Record<PullRequestNews, string> = {
  changes_requested: "requested changes", review: "a new review with comments", conflict: "a conflict with the base branch",
  checks_failed: "failed checks", approved: "an approval", merged: "a merge", closed: "a close without a merge",
};

describe("agents record the pull request and end the turn", () => {
  it.each(surfaces)("%s has the same rule in the develop, orchestrate and yolo skills", (...surface) => {
    const [develop, orchestrate, yolo] = ["develop", "orchestrate", "yolo"].map((name) => skill(surface, name));
    for (const text of [develop, orchestrate, yolo]) expect(text.split(RULE)).toHaveLength(2);
    expect(watchStep(develop)).toBe(canonical);
    expect(lineWith(orchestrate, "- **Don't wait in a loop for a pull request.**")).toEqual(inOrchestrate);
    expect(lineWith(yolo, "**Pull requests.**")).toEqual(inYolo);
    expect(deliverySection(develop)).toContain("Then look at `watch.active` in the answer and end the turn, as Step 5.2 says.");
    expect(skill(surface, "quick-dev")).toContain("Step 5.2 of the develop skill says when Chorus watches it and wakes you, and what to do when it doesn't, as for a task without an idea.");
  });

  it("the texts around the rule are there, so the comparison above compares something", () => {
    expect(canonical).toContain(RULE);
    for (const lines of [inOrchestrate, inYolo]) {
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(RULE);
      expect(lines[0]).toContain("First go on with every");
      expect(lines[0]).toContain(`"${BLOCKED}"`);
    }
  });

  it("names everything that Chorus tells", () => {
    const [told] = lineWith(canonical, "- **What Chorus tells:**");
    for (const text of Object.values(NEWS)) expect(told).toContain(text);
  });

  it("says what to do for every reason why Chorus doesn't watch", () => {
    const rows = lineWith(canonical, "| `").filter((row) => !row.startsWith("| `watch.reason`")).join("\n");
    const named = [...rows.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, name]) => name).filter((name) => !name.startsWith("chorus_"));
    expect(named.sort()).toEqual(Object.keys(REASONS).sort());
    expect(canonical).toContain("report each new status with `chorus_record_branch`. Don't loop here either");
  });

  // What the service does is in the tests of the block, the watch and the approval requests.
  it("says for a pull request that isn't watched what wakes the agent, and that it asks for the merge", () => {
    const unwatched = canonical.slice(canonical.indexOf("**When Chorus doesn't watch the pull request,**"));
    expect(unwatched).toContain("1. **Before you submit the task,** flag it as blocked with an end time (`until`) and end the turn.");
    expect(unwatched).toContain("2. **After you submit, the flag wakes nobody.**");
    expect(unwatched).toContain("3. **Ask for the merge of your own pull request,** because Chorus doesn't tell anyone that it can be merged.");
    expect(unwatched).toContain("If you can't see the checks, submit without them and say so in the summary.");
    expect(unwatched).toContain("A project's own rule about when to ask for a merge comes first.");
    expect(unwatched).toContain("for a task without an idea, and on a server without `chorus_record_branch`");
    expect(lineWith(canonical, "- **Ready to merge:**")).toEqual([expect.stringContaining("while `watch.active` is `true`, Chorus puts a pull request that can be merged into the Pending list")]);
  });
});
