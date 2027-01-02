import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUSH_RULE_EXCEPTION } from "../../cli/prompts.mjs";
import { sessionWorkflow } from "../../packages/chorus-pi/lib/lib";
import { joinAgySkill } from "./helpers/agy-skill";
import { DELIVERY_HEADING, deliverySection } from "./helpers/delivery-section";

// Agents deliver to an idea's branch only as the skill they read tells them to. Every shipped copy has the same section, and every
// place that forbids a merge or a push without a person's approval also names the one exception. The git commands of the section
// are run in idea-branch-delivery-git.test.ts.
const root = path.resolve(__dirname, "../..");
const raw = (file: string) => readFileSync(path.join(root, file), "utf8");
const read = (file: string) => joinAgySkill(root, file, raw(file));

const surfaces = [
  { name: "Standalone", dir: "public/skill", prefix: "", suffix: "-chorus" },
  { name: "Claude Code", dir: "public/chorus-plugin/skills", prefix: "", suffix: "" },
  { name: "Codex/TRAE", dir: "plugins/chorus/skills", prefix: "", suffix: "" },
  { name: "OpenClaw", dir: "packages/openclaw-plugin/skills", prefix: "", suffix: "" },
  { name: "Kiro", dir: "public/kiro-plugin/.kiro/skills", prefix: "chorus-", suffix: "" },
  { name: "Pi", dir: "packages/chorus-pi/skills", prefix: "", suffix: "" },
  { name: "dsh", dir: "packages/chorus-dsh/skills", prefix: "", suffix: "-chorus" },
  { name: "Hermes", dir: "packages/chorus-hermes/chorus/skills", prefix: "", suffix: "" },
  { name: "agy", dir: "public/agy-plugin/skills", prefix: "chorus-", suffix: "" },
];
const skill = (surface: (typeof surfaces)[number], name: string) => `${surface.dir}/${surface.prefix}${name}${surface.suffix}/SKILL.md`;

const canonical = deliverySection(read("public/skill/develop-chorus/SKILL.md"));
const reviewLink = /\[Shared pull-request review\]\(([^)]+)#shared-pull-request-review\)/;
const normalizeReviewLink = (text: string) => text.replace(reviewLink, "[Shared pull-request review](#shared-pull-request-review)");

// The Yolo wake message is about an idea and says "a task's `delivery`". The skills speak to the agent that has a task and say "the task's".
const SKILL_EXCEPTION = PUSH_RULE_EXCEPTION.replace("when a task's `delivery`", "when the task's `delivery`");
const hasException = (text: string) => text.includes(SKILL_EXCEPTION) || text.includes(PUSH_RULE_EXCEPTION);

// What the section must say, in its own words.
const steps = [
  "### 1. Start\n", "### 2. Commit\n", "### 3. Save unfinished work\n", "### 4. Deliver\n", "### 5. Pull request\n",
  "### 6. Conflict with the base branch\n", "### 7. Clean up\n", "### 8. Fixes after a review\n",
];
const rules = [
  // When it applies
  "Only when `delivery.mode` is `idea_branch`, and in each repository only while its `target` in `delivery.repositories` is `idea_branch`.",
  "when the mode is `own_pr`, when the repository's `target` is `own_pr`",
  "when the task has no `delivery` (an older server)",
  // What may be pushed
  `Never merge or push without explicit human approval. ${SKILL_EXCEPTION}`,
  "The approval is for the agent that has the task, and for the idea's assigned agent when it merges the base branch in (step 6). A reviewer pushes nothing.",
  "**Never force-push the idea's branch.**",
  "**Never record the temporary branch in Chorus.**",
  "Never merge the pull request.",
  "If `$BRANCH` is the same as `$BASE`, or is another branch that people share, such as the default branch or a release branch, stop and say so on your task.",
  "with the values in single quotes as shown, and keep the double quotes in every command",
  // The two rules for trouble
  "**If the idea's branch fails its tests because of another task,** comment on that task and mention its agent. Do not fix it silently.",
  "**If you cannot push,** say so on your task and ask the idea's assigned agent. Do not open a pull request elsewhere.",
  // A merge that Chorus doesn't know about
  "read its state from the Git host before step 1 and again right before every push to `$BRANCH`, for example with `gh pr view '<pullRequestUrl>' --json state --jq .state`.",
  "**It is merged:** do not push to `$BRANCH`, and do not create that branch again.",
  'chorus_record_branch({ ideaUuid: "<idea-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>", pullRequestUrl: "<pullRequestUrl>", status: "merged" })',
  "on the task's idea (its `ideaUuid`, else the first of its proposal's `inputUuids`) and not on the task:",
  "Then read `delivery` again and follow it.",
  "If it still gives `idea_branch` with the merged one, treat the repository as `own_pr`.",
  "take along only those of your commits that the merged pull request does not have.",
  "**Its state can't be read:** go on with the steps below, and say so in your work report.",
  "4. Check again that the pull request is not merged, as described before step 1. Then push, never with force:",
  // The steps
  "If git refuses this push, another agent has just created the branch, which is fine.",
  'chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>" })',
  // The list of worktrees is the first command of the block, before the three that read the task's branch and the mark.
  'git worktree list\ngit rev-parse --verify --quiet "refs/heads/$TASK_BRANCH"',
  "If a listed folder was deleted, run `git worktree prune` and list again.",
  "This worktree is detached and marked for this task.** Resume step 6 here before switching branches.",
  "Another worktree shows `[$TASK_BRANCH]` or is detached for this task in step 6.",
  'git -C "$OTHER" rev-parse --verify --quiet "refs/worktree/chorus-merging/$TASK"',
  'git update-ref "refs/worktree/chorus-merging/$TASK" HEAD',
  'git update-ref -d "refs/worktree/chorus-merging/$TASK"',
  "write a `'` inside any value, including `BASE`, as `'\\''`",
  "When there was no conflict to fix, as it can be when the idea's assigned agent merges before the final review, git finishes the merge by itself: leave out `git commit`.",
  "Always start from the idea's branch, never from the base branch.",
  "If git refuses the push, another agent has taken over the task: stop, keep your commits, and read the task.",
  "If the two tasks want opposite things, run `git rebase --abort`, stop, and ask the idea's assigned agent.",
  "If git refuses because the branch has moved, another task delivered first. Go back to point 1.",
  "If the host says that one exists already, use that one.",
  "**Report facts after every push to a shared branch with a PR.**",
  'chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>", pullRequestUrl: "<link>", status: "draft", headSha: "<full SHA>", changedLines: 42, changedFiles: 3, canMerge: false })',
  "Keep the `&&`: the mark may move only after git accepted the push.",
  'origin "refs/heads/$TASK_BRANCH:refs/heads/$TASK_BRANCH" &&\n  git update-ref "$SAVED" "refs/heads/$TASK_BRANCH"',
  "The command names your task's branch, so it saves that branch also while you are on another commit, as in step 6.",
  "--title '<title of the idea>' --body '<what the idea delivers>'",
  "Put the title and the body in single quotes, like the values above, so that the shell runs nothing in them; write a `'` inside them as `'\\''`.",
  "A commit that only merges the base branch in gets no `Chorus-Task` line.",
  "It is not a merge of the pull request, which stays forbidden.",
  "Keep the `&&`: the mark may go only after git accepted the delete.",
  "Without the second command, git would refuse your next save.",
  "A fix is a new commit.",
  // Older git
  "`--trailer` needs git 2.32. With an older git, write the line yourself",
  "`--write-tree` needs git 2.38. With an older git, run",
  "The commands as written need git 2.38. With the two replacements in steps 2 and 6 they work from git 2.23.",
];
const missing = (text: string) => [...steps, ...rules].filter((part) => !text.includes(part));

// "Never merge or push", "do not merge or push", "Do not push, merge, ...": the rule against shipping without a person's approval.
const PUSH_RULE = /\b(?:never|not) (?:merge or push|push or merge|push, merge|merge, push)\b/i;

/** The paragraphs and list items of `text` that have the rule without the exception, with line breaks read as spaces. */
function rulesWithoutException(text: string): string[] {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => PUSH_RULE.test(part) && !hasException(part));
}
const rulesIn = (text: string) => text.split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.) )/).filter((part) => PUSH_RULE.test(part.replace(/\s+/g, " "))).length;

/** The shell variables of a command that stand outside double quotes, where the shell would split or run their value. */
function unquotedVariables(command: string): string[] {
  const found: string[] = [];
  const quoted = [false]; // one entry for the command and one for each open "$("
  for (let at = 0; at < command.length; at++) {
    const inQuotes = quoted[quoted.length - 1];
    const char = command[at];
    if (char === "'" && !inQuotes) at = command.indexOf("'", at + 1);
    else if (char === '"') quoted[quoted.length - 1] = !inQuotes;
    else if (command.startsWith("$(", at)) quoted.push(false);
    else if (char === ")" && quoted.length > 1) quoted.pop();
    else if (char === "$" && !inQuotes) found.push(command.slice(at).match(/^\$\w*/)![0]);
  }
  return found;
}

/** Every file under `dir`, relative to the repository. */
function filesUnder(dir: string): string[] {
  return readdirSync(path.join(root, dir)).flatMap((entry) => {
    const file = `${dir}/${entry}`;
    if (entry === "node_modules" || entry === "dist") return [];
    return statSync(path.join(root, file)).isDirectory() ? filesUnder(file) : [file];
  });
}

describe("\"Deliver to the idea's branch\" in the develop skill of all nine copies", () => {
  it.each(surfaces)("$name has the section once, with the same text as every other copy", (surface) => {
    const text = read(skill(surface, "develop"));
    expect(text.split(DELIVERY_HEADING)).toHaveLength(2);
    const section = deliverySection(text);
    expect(missing(section)).toEqual([]);
    const target = section.match(reviewLink)?.[1];
    expect(target).toBeDefined();
    const targetPath = path.posix.join(path.posix.dirname(skill(surface, "develop")), target!);
    expect(raw(targetPath)).toContain("## Shared pull-request review\n");
    expect(normalizeReviewLink(section)).toBe(normalizeReviewLink(canonical));
  });

  it("has the eight steps in order", () => {
    const positions = steps.map((step) => canonical.indexOf(step));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(canonical.match(/^### /gm)).toHaveLength(steps.length);
  });

  it("fails for a copy that differs, that lacks a rule, or that has no section", () => {
    expect(deliverySection("## Overview\nNo delivery rules.\n")).toBe("");
    expect(deliverySection(`${DELIVERY_HEADING}\none\n${DELIVERY_HEADING}\ntwo\n`)).toBe("");
    expect(missing("")).toEqual([...steps, ...rules]);
    const changed = canonical.replace("never with force", "with force if needed");
    expect(changed).not.toBe(canonical);
    for (const part of [...steps, ...rules]) expect(missing(canonical.replace(part, "REMOVED")), part).toContain(part);
  });

  it("quotes every variable in every command, because a branch name can hold shell characters", () => {
    const commands = [
      ...[...canonical.matchAll(/`((?:git|gh) [^`\n]+)`/g)].map((match) => match[1]),
      ...[...canonical.matchAll(/^\s*((?:git|gh) .+)$/gm)].map((match) => match[1]),
    ];
    expect(commands.length).toBeGreaterThan(30);
    for (const command of commands) expect(unquotedVariables(command), command).toEqual([]);
    expect(unquotedVariables('git push origin HEAD:refs/heads/$BRANCH')).toEqual(["$BRANCH"]);
    expect(unquotedVariables('git branch -m "$TASK_BRANCH" "old-$(git rev-parse --short $TASK_BRANCH)"')).toEqual(["$TASK_BRANCH"]);
    expect(unquotedVariables("git log --format='%h $s' \"$BASE\"")).toEqual([]);
  });

  it("sets the values that come from Chorus in single quotes, where the shell runs nothing", () => {
    const [block] = canonical.match(/^TASK='<task-uuid>'\n[\s\S]*?^SAVED=.*$/m)!;
    expect(block.split("\n").map((line) => line.replace(/ +#.*$/, ""))).toEqual([
      "TASK='<task-uuid>'", "BRANCH='<delivery.branch>'", "TASK_BRANCH='<delivery.taskBranch>'", "BASE='<base branch>'",
      'SAVED="refs/worktree/chorus-saved/$TASK"',
    ]);
  });

  it("is the section that the wake message names", () => {
    expect(raw("cli/prompts.mjs")).toContain(`follow "${DELIVERY_HEADING.slice(3)}" in the develop skill`);
  });

  it.each(surfaces)("$name points to the section where an agent decides on a branch", (surface) => {
    const pointer = `"${DELIVERY_HEADING.slice(3)}"`;
    const develop = read(skill(surface, "develop"));
    const step = develop.split("### Step 5.1: Record Your Branch and Pull Request\n")[1].split(/^### /m)[0];
    expect(step).toContain(`When its \`mode\` is \`idea_branch\`, the work goes to the idea's shared branch, and you follow the section ${pointer} of this skill`);
    const quickDev = read(skill(surface, "quick-dev"));
    expect(quickDev.split("**Branch and pull request:**")[1].split(/^### /m)[0]).toContain(`you follow ${pointer} in the develop skill`);
  });

  it("the steps that a plugin gives its workers point to the section before they record a branch", () => {
    const pasted = ["dsh", "OpenClaw", "Hermes"].map((name) => {
      const [, prompt] = read(skill(surfaces.find((surface) => surface.name === name)!, "develop")).split(/\n(?:Your )?Chorus task UUID: <task-uuid>\n/);
      return prompt.slice(0, prompt.indexOf("\n```"));
    });
    const injected = [
      raw("public/chorus-plugin/bin/on-subagent-start.sh").replaceAll('\\"', '"'),
      raw("public/agy-plugin/scripts/on-session-start.sh").replaceAll('\\"', '"'),
      sessionWorkflow("s"),
      raw("packages/chorus-pi/agents/chorus-worker.md").replaceAll("`", ""),
    ];
    for (const text of [...pasted, ...injected]) {
      const pointer = text.indexOf(`When its mode is idea_branch, the work goes to the idea's shared branch: follow "${DELIVERY_HEADING.slice(3)}" in the develop skill`);
      expect(pointer).toBeGreaterThan(-1);
      expect(pointer).toBeLessThan(text.indexOf("chorus_record_branch({ "));
    }
  });
});

describe("the rule against merging or pushing without a person's approval", () => {
  const listed = [
    ...surfaces.flatMap((surface) => ["develop", "orchestrate", "idea"].map((name) => ({ file: skill(surface, name), atLeast: name === "develop" ? 2 : 1 }))),
    { file: "public/kiro-plugin/.kiro/agents/chorus.md", atLeast: 2 },
    { file: "public/agy-plugin/rules/AGENTS.md", atLeast: 1 },
    { file: "packages/chorus-dsh/cordis.patch.yml", atLeast: 1 },
  ];

  it.each(listed)("$file keeps the rule and names the exception each time", ({ file, atLeast }) => {
    const text = read(file);
    expect(rulesIn(text)).toBeGreaterThanOrEqual(atLeast);
    expect(rulesWithoutException(text)).toEqual([]);
    // These places speak to the agent that has the task.
    const oneLine = text.replace(/\s+/g, " ");
    expect(oneLine.split(SKILL_EXCEPTION).length - 1).toBeGreaterThanOrEqual(atLeast);
    expect(oneLine).not.toContain(PUSH_RULE_EXCEPTION);
  });

  it("no other file that a plugin ships has the rule without the exception", () => {
    const shipped = [
      "public/skill", "public/chorus-plugin", "plugins/chorus", "packages/openclaw-plugin/skills", "public/kiro-plugin",
      "packages/chorus-pi/skills", "packages/chorus-pi/agents", "packages/chorus-dsh/skills", "packages/chorus-dsh/cordis.patch.yml",
      "packages/chorus-hermes/chorus/skills", "public/agy-plugin",
    ].flatMap((entry) => (statSync(path.join(root, entry)).isDirectory() ? filesUnder(entry) : [entry]))
      .filter((file) => /\.(md|json|ya?ml|sh|toml|txt)$/.test(file));
    expect(shipped.length).toBeGreaterThan(150);
    const withRule = shipped.filter((file) => rulesIn(raw(file)) > 0);
    // The split agy skills are read as they are on disk here, so the listed skills appear under both of their files.
    for (const { file } of listed) expect(withRule.some((found) => path.dirname(found) === path.dirname(file)), file).toBe(true);
    for (const file of withRule) expect(rulesWithoutException(raw(file)), file).toEqual([]);
  });

  it("uses the sentence of the Yolo wake message, for the task at hand", () => {
    expect(SKILL_EXCEPTION).not.toBe(PUSH_RULE_EXCEPTION);
    expect(SKILL_EXCEPTION).toBe(
      "One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval " +
      "to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.",
    );
    expect(PUSH_RULE_EXCEPTION).toBe(
      "One exception: when a task's `delivery` sends its work to the idea's branch, that option being on is the approval " +
      "to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.",
    );
  });

  it("no text ties the approval to somebody turning the option on, because new projects start with it on", () => {
    const texts = [
      ...["public", "plugins", "packages"].flatMap(filesUnder).filter((file) => /\.(md|ya?ml|sh|mjs|ts|py)$/.test(file) && !/node_modules|\/dist\//.test(file)),
      "cli/prompts.mjs", "docs/DAEMON.md", "docs/MCP_TOOLS.md", "docs/PERMISSIONS.md",
      ...["daemon-wake-coalescing", "openclaw-event-bridge", "stage-advance-wake"].map((name) => `openspec/specs/${name}/spec.md`),
    ];
    const old = /turning\W+(?:that|this|the)\W+option\W+on\W+is\W+the\W+(?:approval|permission)/i;
    expect(old.test("turning that\n          option on is the approval")).toBe(true);
    expect(texts.filter((file) => old.test(raw(file)))).toEqual([]);
  });

  it("finds a rule that lacks the exception, also in a wrapped paragraph and in a list", () => {
    const rule = "Never merge or push without explicit human approval.";
    expect(rulesWithoutException(`Intro.\n\n${rule}\n`)).toEqual([rule]);
    expect(rulesWithoutException(`- One.\n- Keep the human in the verify seat. Never merge\n  or push without explicit human approval.\n- Two.\n`)).toHaveLength(1);
    expect(rulesWithoutException("Complete it, but do NOT merge or push a pull request without explicit human approval.")).toHaveLength(1);
    expect(rulesWithoutException("          Do not push, merge, publish, approve, verify, or cross a human-owned gate.\n")).toHaveLength(1);
    // Both wordings count: "the task's" of the skills and "a task's" of the Yolo wake.
    expect(rulesWithoutException(`1. First.\n2. ${rule} ${SKILL_EXCEPTION}\n`)).toEqual([]);
    expect(rulesWithoutException(`1. First.\n2. ${rule} ${PUSH_RULE_EXCEPTION}\n`)).toEqual([]);
    expect(rulesWithoutException(`- ${rule} ${SKILL_EXCEPTION.replace("that branch and to", "that branch\n  and to")}\n`)).toEqual([]);
    expect(rulesWithoutException(`- ${rule} ${SKILL_EXCEPTION.replace("A person merges the PRs.", "")}\n`)).toHaveLength(1);
    const withoutReadyGate = SKILL_EXCEPTION.replace(" when Chorus reports `canLeaveDraft: true`", "");
    expect(rulesWithoutException(`- ${rule} ${withoutReadyGate}\n`)).toHaveLength(1);
    // The exception in the next paragraph does not count: an agent reads the rule alone.
    expect(rulesWithoutException(`${rule}\n\n${SKILL_EXCEPTION}\n`)).toEqual([rule]);
    for (const { file } of listed) {
      const without = read(file).replace(/\s+/g, " ").replaceAll(SKILL_EXCEPTION, "");
      expect(rulesWithoutException(without).length, file).toBeGreaterThan(0);
    }
  });

  it("reviewers stay read-only: no reviewer text names the exception or the delivery section", () => {
    const reviewers = ["public/skill", "public/chorus-plugin", "plugins/chorus", "packages/openclaw-plugin/skills", "public/kiro-plugin",
      "packages/chorus-pi/skills", "packages/chorus-pi/agents", "packages/chorus-dsh/skills", "packages/chorus-hermes/chorus/skills", "public/agy-plugin"]
      .flatMap(filesUnder).filter((file) => /reviewer/.test(file) && /\.(md|json)$/.test(file));
    expect(reviewers.length).toBeGreaterThanOrEqual(27);
    for (const file of reviewers) {
      const text = raw(file).replace(/\s+/g, " ");
      expect(text, file).not.toContain("One exception");
      expect(text, file).not.toContain(DELIVERY_HEADING.slice(3));
      expect(text, file).not.toContain("idea_branch");
    }
  });
});

describe("the idea's branch in the orchestrate and yolo skills of all nine copies", () => {
  const gate =
    "- **Whole-Idea gate:** PASS / PASS WITH NOTES gates only the **completion report and PR**, not individual task verification. " +
    "With shared PRs, the [group gate](#shared-pull-request-review) controls when that group's PRs leave draft.";

  it.each(surfaces)("$name: each shared branch has its own final review and draft gate", (surface) => {
    const text = read(skill(surface, "orchestrate"));
    expect(text.replaceAll("(CONTINUED.md#shared-pull-request-review)", "(#shared-pull-request-review)").split(gate)).toHaveLength(2);
    const [, group] = text.split("## Shared pull-request review\n");
    expect(group).toMatch(/1\. \*\*Prepare the group\.\*\*[^\n]+An earlier set gets its own review while later sets are waiting/);
    expect(group).toMatch(/1\. \*\*Prepare the group\.\*\*[^\n]+merge the base into the PR branch[^\n]+test, then push and report/);
    expect(group).toMatch(/2\. \*\*Request the review\.\*\*[^\n]+cap each cycle at three rounds/);
    expect(group).toMatch(/3\. \*\*Record the outcome\.\*\*[^\n]+chorus_record_final_review/);
    expect(group).toMatch(/4\. \*\*Take the group out of draft\.\*\*[^\n]+canLeaveDraft: true[^\n]+gh pr ready[^\n]+A person merges the PRs\./);
    expect(canonical).toContain("### 6. Conflict with the base branch\n");
  });

  it.each(surfaces)("$name: yolo lists the repositories on the proposal and records the branch before it reports", (surface) => {
    const text = read(skill(surface, "yolo"));
    const [, create] = text.split("chorus_pm_create_proposal({\n");
    expect(create.slice(0, create.indexOf("})"))).toMatch(/inputUuids: \["<idea-uuid>"\],\n +repositories: \["<Owner\/Name>"\]/);
    const record = text.indexOf("chorus_record_branch({ taskUuid: ");
    expect(record).toBeGreaterThan(text.indexOf("chorus_update_task({ taskUuid: "));
    expect(text.slice(record)).toMatch(/^chorus_record_branch\(\{ taskUuid: .*\}\)\n +chorus_report_work\(\{ taskUuid: /);
    // It points to the develop skill instead of repeating its text.
    expect(text.slice(0, record)).toMatch(/Read `delivery` in chorus_get_task first: .*\n.*The develop skill has the steps \(Step 5\.1 and "Deliver to the idea's branch"\)\.\n *$/);
    expect(text).not.toContain("chorus-saved");
  });
});
