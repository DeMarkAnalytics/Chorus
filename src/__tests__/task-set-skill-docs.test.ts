import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import { TOOL_PERMISSIONS } from "@/mcp/tools/permission-map";
import { MAX_SET_REASON, MAX_SET_TITLE, MAX_TASK_SETS } from "@/types/task-set";
import { joinAgySkill } from "./helpers/agy-skill";

// Agents learn about sets of tasks only from the skill they read, so every shipped copy says the same: when a set is allowed,
// what to do when a start is refused, and how the idea's assigned agent handles the two messages and changes the sets.
const root = path.resolve(__dirname, "../..");
const raw = (file: string) => readFileSync(path.join(root, file), "utf8");
const read = (file: string) => joinAgySkill(root, file, raw(file));

const surfaces = [
  { name: "Claude Code", dir: "public/chorus-plugin/skills", prefix: "", suffix: "", overview: "public/chorus-plugin/skills/chorus/SKILL.md" },
  { name: "Standalone", dir: "public/skill", prefix: "", suffix: "-chorus", overview: "public/skill/chorus/SKILL.md" },
  { name: "Codex/TRAE", dir: "plugins/chorus/skills", prefix: "", suffix: "", overview: "plugins/chorus/skills/chorus/SKILL.md" },
  { name: "OpenClaw", dir: "packages/openclaw-plugin/skills", prefix: "", suffix: "", overview: "packages/openclaw-plugin/skills/chorus/SKILL.md" },
  { name: "Kiro", dir: "public/kiro-plugin/.kiro/skills", prefix: "chorus-", suffix: "", overview: "public/kiro-plugin/.kiro/steering/chorus.md" },
  { name: "Pi", dir: "packages/chorus-pi/skills", prefix: "", suffix: "", overview: "packages/chorus-pi/skills/chorus/SKILL.md" },
  // The dsh overview has no table of tools by permission.
  { name: "dsh", dir: "packages/chorus-dsh/skills", prefix: "", suffix: "-chorus", overview: null },
  { name: "Hermes", dir: "packages/chorus-hermes/chorus/skills", prefix: "", suffix: "", overview: "packages/chorus-hermes/chorus/skills/chorus/SKILL.md" },
  { name: "agy", dir: "public/agy-plugin/skills", prefix: "chorus-", suffix: "", overview: "public/agy-plugin/skills/chorus/SKILL.md" },
];
type Surface = (typeof surfaces)[number];
const skill = (surface: Surface, name: string) => read(`${surface.dir}/${surface.prefix}${name}${surface.suffix}/SKILL.md`);
const [claude] = surfaces;

const HEADING = "## Sets of tasks";
const REVIEW_STEP = "#### A2.5: Check the Sets (Only When the Proposal Has Sets)";
const PROPOSAL_STEP = "### Step 3.6: Split the Tasks into Sets (Only When Needed)";

/** From `start`, which must appear once, up to the next line that `end` matches. "" when `start` is missing or appears twice. */
function part(text: string, start: string, end: RegExp): string {
  const pieces = text.split(`${start}\n`);
  return pieces.length === 2 ? pieces[1].split(end)[0] : "";
}
const section = (text: string) => part(text, HEADING, /^## /m);
const reviewStep = (text: string) => part(text, REVIEW_STEP, /^#### /m);
const proposalStep = (text: string) => part(text, PROPOSAL_STEP, /^### /m);
const linesWith = (text: string, start: string) => text.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(start));

const proposal = section(skill(claude, "proposal"));
const develop = section(skill(claude, "develop"));
const orchestrate = section(skill(claude, "orchestrate"));
const review = reviewStep(skill(claude, "review"));

const sharedReview = part(skill(claude, "orchestrate"), "## Shared pull-request review", /^## /m);
const YOLO =
  "**Sets:** Most proposals need no sets. Use `chorus_pm_set_task_sets` for work that requires an earlier merge or for a size split " +
  "requested by a person. Put release or deploy work that needs the merge in a later set. If remaining tasks are in a waiting set, " +
  "first run the [earlier group's review](REVIEW_LINK) and take eligible PRs out of draft. Then report which set waits and for which " +
  "merges. Never start a waiting task another way.";
const START_NOTE =
  "> **Waiting set**: The call is also rejected, with `TASK_SET_WAITING`, when the task's set waits for an earlier set. " +
  "Do not work around it. See \"Sets of tasks\".";
const TOOL_ROWS = [
  "| `chorus_pm_set_task_sets` | Split the task drafts into ordered sets, each with pull requests of its own (see \"Sets of tasks\") |",
  "| `chorus_pm_request_task_set` | Ask a person for a new set in an approved proposal (see \"Sets of tasks\") |",
];

/** The calls of `tool` in `text`, read as the JavaScript that the skills write them in. */
function calls(text: string, tool: string): Record<string, unknown>[] {
  return [...text.matchAll(new RegExp(`^${tool}\\((\\{[\\s\\S]*?\\})\\)$`, "gm"))].map((match) => new Function(`return ${match[1]}`)());
}

describe("sets of tasks in the proposal, develop and orchestrate skills of all nine copies", () => {
  it.each(surfaces)("$name has each section once, with the same text as every other copy", (surface) => {
    for (const [name, canonical] of [["proposal", proposal], ["develop", develop], ["orchestrate", orchestrate]] as const) {
      const text = skill(surface, name);
      expect(text.split(`${HEADING}\n`), name).toHaveLength(2);
      expect(section(text), name).toBe(canonical);
    }
    expect(proposal.length).toBeGreaterThan(2000);
    expect(develop.length).toBeGreaterThan(1500);
    expect(orchestrate.length).toBeGreaterThan(4000);
  });

  it.each(surfaces)("$name: the review skill has the same step for a proposal with sets, before the comments are read", (surface) => {
    const text = skill(surface, "review");
    expect(reviewStep(text)).toBe(review);
    expect(review.length).toBeGreaterThan(1500);
    expect(text.indexOf(REVIEW_STEP)).toBeGreaterThan(text.indexOf("#### A2: Quality Checklist\n"));
    expect(text).toContain(`${review}#### A3: Read Comments\n`);
  });

  it.each(surfaces)("$name: yolo says the same where it writes the task drafts", (surface) => {
    const text = skill(surface, "yolo");
    const target = surface.name === "agy" ? "CONTINUED.md" : "SKILL.md";
    const rule = YOLO.replace("REVIEW_LINK", `../${surface.prefix}orchestrate${surface.suffix}/${target}#shared-pull-request-review`);
    expect(linesWith(text, "**Sets:**")).toEqual([rule]);
    const at = text.indexOf(rule);
    expect(at).toBeGreaterThan(text.indexOf("chorus_pm_add_task_draft({"));
    expect(text.slice(at + rule.length)).toMatch(/^\n\n4\. \*\*Validate/);
  });

  it.each(surfaces)("$name points to the sections from the steps, and names the tools", (surface) => {
    const proposalText = skill(surface, "proposal");
    expect(proposalStep(proposalText)).toBe(proposalStep(skill(claude, "proposal")));
    expect(proposalStep(proposalText)).toContain("The rules and examples are in \"Sets of tasks\" below.");
    expect(proposalText.indexOf(PROPOSAL_STEP)).toBeLessThan(proposalText.indexOf("### Step 4: Review and Refine Drafts\n"));
    expect(proposalText.indexOf(PROPOSAL_STEP)).toBeLessThan(proposalText.indexOf(HEADING));
    expect(linesWith(proposalText, "| `chorus_pm_set_task_sets` |").concat(linesWith(proposalText, "| `chorus_pm_request_task_set` |"))).toEqual(TOOL_ROWS);

    const developText = skill(surface, "develop");
    expect(linesWith(developText, "> **Waiting set**")).toEqual([START_NOTE]);
    const step = part(developText, "### Step 5: Start Working", /^### /m);
    expect(step).toContain(START_NOTE);

    if (surface.overview) {
      const rows = linesWith(read(surface.overview), "| `chorus_pm_create_proposal` /");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatch(/ \/ `chorus_pm_set_task_sets` \/ `chorus_pm_request_task_set` \/ .*\| `proposal:write` \|/);
    }
  });

  it.each(surfaces)("$name starts a shared review by group and keeps the draft transition conditional", (surface) => {
    const text = skill(surface, "orchestrate");
    expect(part(text, "## Shared pull-request review", /^## /m)).toBe(sharedReview);
    expect(sharedReview).toContain("An earlier set gets its own review while later sets are waiting.");
    expect(sharedReview).toContain("Wait for `canLeaveDraft: true`");
    expect(sharedReview).toContain("After a pass, the next review cycle starts at round 1");
    expect(sharedReview).toContain("A person merges the PRs.");
  });

  it("fails for a copy that differs, that has the section twice, or that has none", () => {
    for (const canonical of [proposal, develop, orchestrate]) {
      const text = `## Before\n\ntext\n\n---\n\n${HEADING}\n${canonical}## Next\n`;
      expect(section(text)).toBe(canonical);
      expect(section(text.replace("pull request", "PR"))).not.toBe(canonical);
      expect(section(text.replace(HEADING, "## Sets"))).toBe("");
      expect(section(`${text}\n${HEADING}\nagain\n`)).toBe("");
    }
    const step = `#### A2: Quality Checklist\n\n${REVIEW_STEP}\n${review}#### A3: Read Comments\n`;
    expect(reviewStep(step)).toBe(review);
    expect(reviewStep(step.replace("Each set's reason holds", "Each reason is short"))).not.toBe(review);
    expect(reviewStep("#### A2: Quality Checklist\n\n#### A3: Read Comments\n")).toBe("");
    expect(linesWith(`   ${YOLO.replace("Never start", "Try not to start")}\n`, "**Sets:**")).not.toEqual([YOLO]);
    expect(linesWith("3. Add task drafts\n\n4. **Validate:**\n", "**Sets:**")).toEqual([]);
  });
});

describe("what the skills say about sets", () => {
  it("proposal: a new set needs a merge dependency or a size split requested by a person", () => {
    expect(proposal).toContain("Create a later set for tasks that need the earlier PR to merge, or when a person asks to split an oversized PR.");
    expect(proposal).toContain("A dependency on work that is available on the same branch is not by itself a reason for a separate set.");
    expect(proposal.match(/^- \*\*Needs a set:\*\* /gm)).toHaveLength(1);
    expect(proposal.match(/^- \*\*Needs no set:\*\* /gm)).toHaveLength(1);
    expect(proposal).toMatch(/^- \*\*Needs a set:\*\* .*published only after its pull request is merged.*so they go into set 2\.$/m);
    expect(proposal).toMatch(/^- \*\*Needs no set:\*\* .*depends on the table's task.*Both stay in one set, with one pull request\.$/m);
    expect(proposal).toContain("If you are not sure, use no sets.");
  });

  it("proposal: shows a call that the tool accepts, with the limits that the server has", () => {
    const [call, ...more] = calls(proposal, "chorus_pm_set_task_sets") as { proposalUuid: string; sets: { title: string; reason?: string; taskDraftUuids: string[] }[] }[];
    expect(more).toEqual([]);
    expect(Object.keys(call).sort()).toEqual(["proposalUuid", "sets"]);
    expect(call.sets.length).toBeGreaterThanOrEqual(2);
    call.sets.forEach((set, index) => {
      expect(Object.keys(set).sort()).toEqual(index ? ["reason", "taskDraftUuids", "title"] : ["taskDraftUuids", "title"]);
      expect(set.title.length).toBeLessThanOrEqual(MAX_SET_TITLE);
      expect((set.reason ?? "").length).toBeLessThanOrEqual(MAX_SET_REASON);
      expect(set.taskDraftUuids.length).toBeGreaterThan(0);
    });
    expect(MAX_TASK_SETS).toBe(10);
    expect(proposal).toContain("- Use two to ten sets, or none. Every task draft is in exactly one set.");
    expect(proposal).toContain(`up to ${MAX_SET_REASON} characters. A \`title\` has up to ${MAX_SET_TITLE} characters.`);
    expect(proposal).toContain("- The call replaces all sets, and `sets: []` removes them.");
    expect(proposal).toContain("pass the set's `uuid` as `taskSetUuid` for that task to `chorus_create_tasks`");
    for (const tool of ["chorus_pm_set_task_sets", "chorus_pm_request_task_set"] as const) expect(TOOL_PERMISSIONS[tool]).toBe("proposal:write");
  });

  it("a release or a deploy between two sets is a set of its own, without a pull request", () => {
    expect(proposal).toContain(
      "**Work that requires the merge**, such as release or deploy, gets a later set. " +
      "When the release or deploy needs no PR, put it in a set of its own without a PR.",
    );
    expect(orchestrate).toContain("- A release or a deploy that later tasks need is a set of its own, without a pull request (see \"Sets of tasks\" in the proposal skill).");
    expect(review).toContain("- [ ] **Work that needs the merge goes in a later set.** A release or deploy that needs no PR goes into a set of its own.");
  });

  it("develop: a refused start is not worked around", () => {
    for (const rule of [
      "The call is refused with `TASK_SET_WAITING`.",
      "- **Do not work around it.** Do not write the task's code on another branch or in a pull request of your own.",
      "Do not ask another agent to force the status: `force` does not skip the wait.",
      "- **Leave the task as it is.** Keep it assigned to you. Do not flag it as blocked: Chorus knows this wait and shows it on the task.",
      "- **Say on the task what it waits for,** once, if no comment says so yet.",
      "If a set already announced has a started task and later waits again because an earlier task reopened, Chorus does not announce it again.",
      "- **Only a person can let a waiting set start early.** No agent can, whatever its permissions.",
      "A task that has started is never refused, also after a hand-off or a release.",
      "follow \"Deliver to the idea's branch\" with `delivery.branch` as `chorus_get_task` gives it",
    ]) expect(develop).toContain(rule);
    expect(skill(claude, "develop")).toContain("\n## Deliver to the idea's branch\n");
  });

  it("orchestrate: the two messages come from Chorus, are named by the words the server sends, and need no reply", () => {
    expect(orchestrate).toContain(`A message arrives as a mention from the sender \`${SYSTEM_ACTOR.type}:${SYSTEM_ACTOR.uuid}\``);
    expect(orchestrate).toContain("**These messages need no reply.** Do what the message asks, and do not answer it.");
    expect(orchestrate).toContain(
      `The wake text of a mention ends with "then respond" and offers a mention of \`${SYSTEM_ACTOR.type}:${SYSTEM_ACTOR.uuid}\`: ` +
      "that is not a valid mention and reaches nobody.",
    );
    expect(orchestrate).toContain("- **`Set 2 \"<title>\" can start`.**");
    expect(orchestrate).toContain("- **`<pull request> was closed without merging, so set 2 \"<title>\" keeps waiting`.**");
    // The server builds the two texts with these words, and the daemon's wake text ends as the skill says.
    const notice = raw("src/services/task-set-notice.service.ts");
    expect(notice).toContain("} can start: ");
    expect(notice).toContain("} was closed without merging, so ${nameOf(state)} keeps waiting.");
    expect(notice).toContain('`${capital ? "Set" : "set"} ${set.position} "${plain(set.title)}"`');
    expect(raw("cli/prompts.mjs")).toContain("to see the conversation, then respond.\\n${mentionGuidance(n, n.entityType)}");
    expect(orchestrate).toContain("record that pull request before you start");
    expect(orchestrate).toContain("Chorus refuses that with `TASK_SET_RECORD_IN_USE` while a later set is not finished.");
  });

  it("orchestrate: shows how to record a replacement pull request, move a task and ask for a new set", () => {
    const [record] = calls(orchestrate, "chorus_record_branch");
    expect(Object.keys(record).sort()).toEqual(["branch", "canMerge", "changedFiles", "changedLines", "headSha", "pullRequestUrl", "repository", "status", "taskUuid"]);
    expect(orchestrate).toContain("**Record a replacement pull request.** Record the new pull request in the same repository, with a task of the set that the closed one belongs to:");
    expect(orchestrate).toContain("The closed pull request stops counting when the newer one is merged.");

    const [move] = calls(orchestrate, "chorus_update_task");
    expect(Object.keys(move).sort()).toEqual(["taskSetUuid", "taskUuid"]);
    expect(orchestrate).toContain("- Send the move in a call of its own, without `status`.");
    expect(orchestrate).toContain("Do it only when the task can really share that pull request, never to get past the wait.");

    const [request] = calls(orchestrate, "chorus_pm_request_task_set");
    expect(Object.keys(request).sort()).toEqual(["proposalUuid", "reason", "taskUuids", "title"]);
    expect(orchestrate).toContain("- The new set is always the last one, and none of its tasks may have started.");
    expect(orchestrate).toContain(
      "- **When the set is `declined` although the person approved it,** a rule no longer held at that moment, for example because one of " +
      "the tasks had started. Call `chorus_pm_request_task_set` again: it refuses and names the rule that no longer holds.",
    );
    expect(orchestrate).toContain("**Follow-up work after every set is merged** goes into the last set, as a new task: `chorus_create_tasks` with the `taskSetUuid` of the last set.");
    expect(orchestrate).toContain("the task gets a pull request of its own");
  });

  it("orchestrate: only a person can let a waiting set start", () => {
    expect(orchestrate).toContain("**Only a person can let a waiting set start.** No agent can, whatever its permissions, and `force` does not skip the wait.");
    expect(orchestrate).toContain("Never start the work somewhere else to get around it.");
    expect(orchestrate).toContain("raise one approval request on the Idea (`chorus_request_approval`)");
    expect(orchestrate).toContain("The answer alone starts nothing: the person lets the set start on the page");
  });

  it("review: a reviewer checks that each set's reason holds", () => {
    expect(review).toContain("- [ ] **Each set's reason holds.** Verify that the tasks need an earlier PR to merge or that a person requested a split due to the earlier PR's size.");
    expect(review).toContain("A dependency on code available on the same branch alone does not justify a set.");
    expect(review).toContain("When a reason does not hold, reject the proposal.");
    expect(review).toContain("Only a person can let a waiting set start");
    expect(review.match(/^- \[ \] /gm)).toHaveLength(5);
  });

  it("the nine proposal reviewers check the sets with the same line, as the review skill does, and the other reviewers don't", () => {
    const prompt = (file: string) => (file.endsWith(".json") ? (JSON.parse(raw(file)) as { prompt: string }).prompt : raw(file));
    const reviewers = (kind: string) => [
      `public/chorus-plugin/agents/${kind}-reviewer.md`, `public/skill/${kind}-reviewer-chorus/SKILL.md`,
      `plugins/chorus/skills/chorus-${kind}-reviewer/SKILL.md`, `packages/openclaw-plugin/skills/${kind}-reviewer/SKILL.md`,
      `packages/chorus-pi/agents/chorus-${kind}-reviewer.md`, `packages/chorus-dsh/skills/${kind}-reviewer-chorus/SKILL.md`,
      `packages/chorus-hermes/chorus/skills/chorus-${kind}-reviewer/SKILL.md`, `public/kiro-plugin/.kiro/agents/chorus-${kind}-reviewer.json`,
      `public/agy-plugin/agents/chorus-${kind}-reviewer.md`,
    ];
    const [first, ...rest] = reviewers("proposal").map((file) => linesWith(prompt(file), "- **Sets**:"));
    expect(first).toHaveLength(1);
    for (const lines of rest) expect(lines).toEqual(first);
    const [line] = first;
    // The line stands right after the check of the dependencies.
    for (const file of reviewers("proposal")) expect(prompt(file), file).toContain(`do not edit drafts as the reviewer.\n${line}\n`);
    for (const file of [...reviewers("task"), ...reviewers("code")]) expect(linesWith(prompt(file), "- **Sets**:"), file).toEqual([]);

    // The same rule as step A2.5 of the review skill, also for how serious a finding is.
    expect(line).toContain("`chorus_get_proposal` returns them in `taskSetDrafts[]`");
    expect(review).toContain("`chorus_get_proposal` returns the sets of the task drafts in `taskSetDrafts[]`");
    expect(line).toMatch(/earlier (?:PR|pull request).{0,40}merge/);
    expect(line).toMatch(/person.{0,30}(?:ask|request).{0,55}(?:split|size)/);
    expect(line).toContain("BLOCKER");
    expect(review).toContain("When a reason does not hold, reject the proposal. Name the set in the note, and the tasks that can share the earlier pull request.");
    expect(line).toContain("When the list is empty, or an older server returns no such field, skip this check and report nothing about it.");
    expect(review).toContain("With an empty list, the proposal has no sets and this step does not apply.");
  });

  it("names only tools, fields and codes that the tools reference has", () => {
    const reference = raw("docs/MCP_TOOLS.md");
    const texts = [proposal, develop, orchestrate, review, YOLO, START_NOTE, ...TOOL_ROWS].join("\n");
    const named = new Set(texts.match(/\b(?:chorus_[a-z_]+|TASK_[A-Z_]+|[EW]-SET-[A-Z-]+|taskSet[A-Za-z]*|featureBranch\.enabled|delivery\.[A-Za-z]+)/g));
    for (const name of ["chorus_pm_set_task_sets", "chorus_pm_request_task_set", "TASK_SET_WAITING", "TASK_SET_RECORD_IN_USE", "TASK_SET_MERGED",
      "TASK_SET_ORDER", "TASK_SET_EMPTY", "TASK_STARTED", "W-SET-NO-DEP", "W-SET-OFF", "taskSetUuid", "taskSets", "taskSetDrafts", "delivery.taskSet"]) {
      expect(named, name).toContain(name);
    }
    // "E-SET-" stands for the group "E-SET-*", and "delivery.taskSet" and "delivery.branch" are fields of `delivery`.
    for (const name of named) {
      const [, field] = name.match(/^delivery\.(\w+)$/) ?? [];
      expect(reference, name).toContain(field ? `"${field}":` : name);
    }
  });
});
