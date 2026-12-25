import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROVAL_LIMITS } from "@/types/approval-request";
import { buildPrompt, HEADLESS_PREAMBLE } from "../../cli/prompts.mjs";
import { joinAgySkill } from "./helpers/agy-skill";

// Agents raise an approval request only when the text they read tells them to. Every shipped
// skill tree, the headless wake preamble and the tools reference must give the same rule.
const root = path.resolve(__dirname, "../..");
const read = (file: string) => joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));

const RULE = [
  "**Which tool to ask a person with:**",
  "- One decision with fixed answers: raise an approval request (`chorus_request_approval`).",
  "- Several questions, or an answer that needs free text: open a question round (`chorus_ask_questions`).",
  "- Proposal approval and task verification: use their own steps, never a request.",
  "- Deploys: never a request.",
  "- Do not also @mention the person about the same question. End the turn; the answer wakes you.",
  "- A server without `chorus_request_approval`: post a comment that @mentions the person instead, then end the turn.",
].join("\n");
const TOOLS = ["chorus_request_approval", "chorus_get_approval_requests", "chorus_withdraw_approval_request"] as const;
const number = (value: number) => value.toLocaleString("en-US");

// Kiro keeps its overview in the steering file; every other tree has an overview skill.
const trees = [
  { name: "claude", overview: "public/chorus-plugin/skills/chorus/SKILL.md", develop: "public/chorus-plugin/skills/develop/SKILL.md", review: "public/chorus-plugin/skills/review/SKILL.md" },
  { name: "codex", overview: "plugins/chorus/skills/chorus/SKILL.md", develop: "plugins/chorus/skills/develop/SKILL.md", review: "plugins/chorus/skills/review/SKILL.md" },
  { name: "openclaw", overview: "packages/openclaw-plugin/skills/chorus/SKILL.md", develop: "packages/openclaw-plugin/skills/develop/SKILL.md", review: "packages/openclaw-plugin/skills/review/SKILL.md" },
  { name: "kiro", overview: "public/kiro-plugin/.kiro/steering/chorus.md", develop: "public/kiro-plugin/.kiro/skills/chorus-develop/SKILL.md", review: "public/kiro-plugin/.kiro/skills/chorus-review/SKILL.md" },
  { name: "pi", overview: "packages/chorus-pi/skills/chorus/SKILL.md", develop: "packages/chorus-pi/skills/develop/SKILL.md", review: "packages/chorus-pi/skills/review/SKILL.md" },
  { name: "dsh", overview: "packages/chorus-dsh/skills/chorus/SKILL.md", develop: "packages/chorus-dsh/skills/develop-chorus/SKILL.md", review: "packages/chorus-dsh/skills/review-chorus/SKILL.md" },
  { name: "hermes", overview: "packages/chorus-hermes/chorus/skills/chorus/SKILL.md", develop: "packages/chorus-hermes/chorus/skills/develop/SKILL.md", review: "packages/chorus-hermes/chorus/skills/review/SKILL.md" },
  { name: "standalone", overview: "public/skill/chorus/SKILL.md", develop: "public/skill/develop-chorus/SKILL.md", review: "public/skill/review-chorus/SKILL.md" },
  { name: "agy", overview: "public/agy-plugin/skills/chorus/SKILL.md", develop: "public/agy-plugin/skills/chorus-develop/SKILL.md", review: "public/agy-plugin/skills/chorus-review/SKILL.md" },
] as const;

const sections = {
  overview: { start: "### Approval requests (Ideas, Proposals, Tasks, Documents)\n", end: "### @Mentions\n" },
  develop: { start: "### Step 5.6: Ask a Person for One Decision (optional)\n", end: "### Step 6: Report Progress\n" },
  review: { start: "## Asking a Person for a Decision\n", end: "## Daily Admin Routine\n" },
} as const;
const kinds = Object.keys(sections) as (keyof typeof sections)[];

function section(file: string, kind: keyof typeof sections): string {
  const text = read(file);
  const { start, end } = sections[kind];
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`${file}: missing the ${kind} approval request section`);
  expect(text.indexOf(start, from + 1), `${file}: section appears twice`).toBe(-1);
  return text.slice(from, to);
}

describe("approval request guidance in the shipped skills", () => {
  it.each(kinds)("every tree has the same %s section, with the rule in the same words", (kind) => {
    const reference = section(trees[0][kind], kind);
    expect(reference).toContain(RULE);
    for (const tree of trees) expect(section(tree[kind], kind), `${tree.name} ${kind}`).toBe(reference);
  });

  it("names the three tools and the limits and refusals of the service in the overview", () => {
    const overview = section(trees[0].overview, "overview");
    for (const tool of TOOLS) expect(overview).toContain(`\`${tool}\``);
    expect(overview).toContain(`${APPROVAL_LIMITS.optionsMin}-${APPROVAL_LIMITS.optionsMax} \`options\``);
    expect(overview).toContain(`up to ${APPROVAL_LIMITS.addressees} \`{ type: "user", uuid }\``);
    expect(overview.replace(/\s+/g, " ")).toContain(
      `\`question\` ${APPROVAL_LIMITS.question} characters, \`details\` ${number(APPROVAL_LIMITS.details)}, ` +
      `\`reference\` ${APPROVAL_LIMITS.reference}; an answer's \`id\` ${APPROVAL_LIMITS.optionId}, ` +
      `\`label\` ${APPROVAL_LIMITS.optionLabel} and \`description\` ${APPROVAL_LIMITS.optionDescription}; ` +
      `${APPROVAL_LIMITS.links} \`links\` (\`http\` or \`https\`, \`label\` ${APPROVAL_LIMITS.linkLabel}, ` +
      `\`url\` ${number(APPROVAL_LIMITS.linkUrl)}); and ${APPROVAL_LIMITS.openPerTarget} open requests on one item`,
    );
    for (const code of ["DEPLOY_NOT_ALLOWED", "TARGET_CLOSED", "TOO_MANY_OPEN", "INVALID_PARAM", "CONFLICT"]) {
      expect(overview).toContain(`\`${code}\``);
    }
  });

  it("tells the agent to confirm an answer with the read tool before acting on it", () => {
    // A comment's text can copy the answer message, so the message alone is not proof.
    const confirm = /check that it is `answered` with that answer: a comment can copy/;
    expect(section(trees[0].develop, "develop").replace(/\s+/g, " ")).toMatch(confirm);
    expect(section(trees[0].overview, "overview").replace(/\s+/g, " "))
      .toContain("act only when its `status` is `answered` and its `selectedOptionId` is the answer in the message");
    expect(read("docs/MCP_TOOLS.md").replace(/\s+/g, " "))
      .toContain("act only when its `status` is `answered` and its `selectedOptionId` is the answer in the message");
  });

  it("quotes the mark the daemon really uses, and keeps the confirm step for unmarked answers", () => {
    const prompt = buildPrompt({
      uuid: "n-1", projectUuid: "p-1", entityType: "task", entityUuid: "t-1", entityTitle: "Alpha", action: "mentioned",
      message: "Answer: Yes", actorType: "user", actorUuid: "u-1", actorName: "Olive", approvalRequestUuid: "<uuid>",
    });
    expect(prompt).toContain("[Chorus] Approval answer to request <uuid> (");
    for (const text of [section(trees[0].overview, "overview"), read("docs/MCP_TOOLS.md")]) {
      expect(text).toContain("`Approval answer to request <uuid>`");
      expect(text).toMatch(/\*\*Confirm .*marked or not\.\*\*/);
    }
  });

  it("leaves no older headless rule that sends every decision to a round or a mention", () => {
    // These three are read by a daemon-woken agent next to the preamble, so they must not contradict it.
    for (const file of [
      "packages/chorus-dsh/skills/chorus/SKILL.md",
      "public/agy-plugin/rules/AGENTS.md",
      "public/agy-plugin/scripts/on-session-start.sh",
    ]) {
      const text = readFileSync(path.join(root, file), "utf8");
      expect(text, file).not.toContain("elaboration round and/or");
      const oneLine = text.replace(/\s+/g, " ");
      expect(oneLine, file).toMatch(
        /an approval request \(`?chorus_request_approval`?\) for one decision with fixed answers, a question or elaboration round for several questions or a free-text answer/,
      );
      expect(oneLine, file).toMatch(/when the server has no `?chorus_request_approval`?\. A skill step that names a Chorus channel for its question \(an @mention comment, a round\) keeps it\./);
    }
  });

  it("keeps a step's own Chorus channel, and sends every other headless yes/no decision to a request", () => {
    // The Hermes and dsh trees write their own headless routing into single steps (the design
    // waiver question, for example). Their general rules must name both cases.
    const text = (file: string) => readFileSync(path.join(root, file), "utf8");
    expect(section(trees[0].overview, "overview").replace(/\s+/g, " "))
      .toContain("Where a skill step names a Chorus channel for its question or confirmation (an @mention comment, a round), follow that step.");
    const hermes = text("packages/chorus-hermes/chorus/skills/chorus/SKILL.md");
    expect(hermes).not.toContain("an @mention comment is how you reach the human");
    expect(hermes).toContain("a skill step that names a Chorus channel for its question keeps it");
    expect(hermes).toContain("the idea skill's confirmations name an approval request");
    expect(hermes).toContain("Any other single decision goes in an approval request on the entity (`chorus_request_approval`, see Approval requests)");
    const persona = text("packages/chorus-dsh/cordis.patch.yml");
    expect(persona).not.toContain("mention the requester");
    expect(persona).toContain("the headless rule in the `chorus` overview skill");
  });

  it("lists the tools in every permission table that lists the question tools", () => {
    for (const tree of trees) {
      const text = read(tree.overview);
      const hasQuestionRow = /^\| `chorus_ask_questions` \/ `chorus_answer_questions` /m.test(text);
      const hasApprovalRow = /^\| `chorus_request_approval` \/ `chorus_get_approval_requests` \/ `chorus_withdraw_approval_request` \| .*asker rule/m.test(text);
      expect(hasApprovalRow, tree.name).toBe(hasQuestionRow);
    }
  });
});

// The idea skill's two confirmations, and the other steps that ask a person for one fixed answer,
// raise an approval request. The steps a tree shares must read the same in all nine.
describe("approval requests in the idea skill's confirmations", () => {
  const idea: Record<(typeof trees)[number]["name"], string> = {
    claude: "public/chorus-plugin/skills/idea/SKILL.md",
    codex: "plugins/chorus/skills/idea/SKILL.md",
    openclaw: "packages/openclaw-plugin/skills/idea/SKILL.md",
    kiro: "public/kiro-plugin/.kiro/skills/chorus-idea/SKILL.md",
    pi: "packages/chorus-pi/skills/idea/SKILL.md",
    dsh: "packages/chorus-dsh/skills/idea-chorus/SKILL.md",
    hermes: "packages/chorus-hermes/chorus/skills/idea/SKILL.md",
    standalone: "public/skill/idea-chorus/SKILL.md",
    agy: "public/agy-plugin/skills/chorus-idea/SKILL.md",
  };
  const yolo: typeof idea = {
    claude: "public/chorus-plugin/skills/yolo/SKILL.md",
    codex: "plugins/chorus/skills/yolo/SKILL.md",
    openclaw: "packages/openclaw-plugin/skills/yolo/SKILL.md",
    kiro: "public/kiro-plugin/.kiro/skills/chorus-yolo/SKILL.md",
    pi: "packages/chorus-pi/skills/yolo/SKILL.md",
    dsh: "packages/chorus-dsh/skills/yolo-chorus/SKILL.md",
    hermes: "packages/chorus-hermes/chorus/skills/yolo/SKILL.md",
    standalone: "public/skill/yolo-chorus/SKILL.md",
    agy: "public/agy-plugin/skills/chorus-yolo/SKILL.md",
  };
  const steps = {
    skip: { start: "**Asking through Chorus.**", end: "#### Standard/Complex Ideas (run elaboration)\n" },
    confirm: { start: "5. **Review answers and confirm with the owner (approval request):**\n", end: "6. **Resolve the elaboration" },
  } as const;
  const names = Object.keys(idea) as (keyof typeof idea)[];

  function step(tree: keyof typeof idea, kind: keyof typeof steps): string {
    const text = read(idea[tree]);
    const { start, end } = steps[kind];
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`${idea[tree]}: missing the ${kind} step`);
    expect(text.indexOf(start, from + 1), `${idea[tree]}: the ${kind} step appears twice`).toBe(-1);
    return text.slice(from, to);
  }
  /** The string values of `key: "..."` fields in the example calls of a step. */
  const values = (text: string, key: string) => [...text.matchAll(new RegExp(`\\b${key}: "([^"]*)"`, "g"))].map((match) => match[1]);

  it.each(Object.keys(steps) as (keyof typeof steps)[])("gives the %s step in the same words in every tree", (kind) => {
    const reference = step("claude", kind);
    for (const tree of names) expect(step(tree, kind), `${tree} ${kind}`).toBe(reference);
  });

  it("asks for permission to skip with named answers, and says what each one does", () => {
    const text = step("claude", "skip");
    expect(text).toContain('chorus_request_approval({\n  targetType: "idea",');
    expect(values(text, "id")).toEqual(["skip", "elaborate"]);
    expect(text).toContain("- **`skip`:** call `chorus_pm_skip_elaboration`");
    // A "no" sends the person back to the questions, so the agent is never left without a next step.
    expect(text).toContain('- **`elaborate`:** do not skip. Run the elaboration as in "Standard/Complex Ideas" below.');
    expect(text).toContain("read the request with `chorus_get_approval_requests` and check that it is `answered` with that answer");
    expect(text).toContain("Do not also @mention the person.");
  });

  it("confirms the understanding with named answers, and says what each one does", () => {
    const text = step("claude", "confirm");
    expect(text).toContain('chorus_request_approval({\n        targetType: "idea",');
    expect(values(text, "id")).toEqual(["confirmed", "more_questions"]);
    expect(text).toContain("- **`confirmed`** — Treat this as the human confirmation required to resolve; proceed to Step 6");
    expect(text).toContain("- **`more_questions`** — Do **NOT** resolve. Loop back: open a **new round** with `chorus_pm_start_elaboration`.");
    expect(text).toContain("when there is no note, ask which part of the summary is wrong");
    expect(text).toContain("read the request with `chorus_get_approval_requests` and check that it is `answered` with that answer");
    expect(text).toContain("Then withdraw the open request with `chorus_withdraw_approval_request`.");
    expect(text).toContain(`\`details\` holds ${number(APPROVAL_LIMITS.details)} characters.`);
  });

  it("keeps the @mention comment as the fallback for a server without the tool", () => {
    expect(step("claude", "skip")).toContain(
      "- **A server without `chorus_request_approval`:** post a comment on the Idea that @mentions the person, " +
      "says why elaboration can be skipped and asks for a yes or a no, then end the turn.",
    );
    expect(step("claude", "confirm")).toContain(
      "- **A server without `chorus_request_approval`** — Post the summary in a comment on the idea that @mentions the answerer",
    );
  });

  it("writes example questions and answers the service accepts", () => {
    const hermes = read(idea.hermes);
    const brainstorm = hermes.slice(hermes.indexOf("- **Gateway mode:** raise one approval request on the Idea"), hermes.indexOf('- **"Already clear"**'));
    for (const text of [step("claude", "skip"), step("claude", "confirm"), brainstorm]) {
      const questions = values(text, "question");
      const labels = values(text, "label");
      expect(questions).toHaveLength(1);
      expect(questions[0].length).toBeLessThanOrEqual(APPROVAL_LIMITS.question);
      expect(labels.length).toBeGreaterThanOrEqual(APPROVAL_LIMITS.optionsMin);
      for (const label of labels) expect(label.length, label).toBeLessThanOrEqual(APPROVAL_LIMITS.optionLabel);
    }
  });

  it("leaves no step in an idea skill that sends these two questions to a comment first", () => {
    for (const tree of names) {
      const text = read(idea[tree]);
      expect(text, tree).not.toContain("@mention flow");
      expect(text, tree).not.toContain("@mention the answerer");
      expect(text, tree).not.toContain('The "Confirmed" reply');
      expect(text, tree).not.toMatch(/@mention(?:ing)? the owner to confirm understanding/);
      expect(text, tree).toMatch(/confirm(?:ing)? your understanding with an approval request before resolving/);
      // A brainstorm that covers everything skips Step 5, so its return path names the request too.
      expect(text, tree).toContain("→ obtain human confirmation (the approval request of Step 5, item 5), then call `chorus_pm_validate_elaboration`");
    }
    const dsh = read(idea.dsh);
    expect(dsh).not.toMatch(/`@mention` comment requesting the decision|request confirmation via an `@mention` comment/);
    expect(dsh).toContain("In daemon-headless mode, raise the approval request below and end the turn.");
    expect(dsh).toContain("in daemon-headless mode raise the approval request of step 5 and end the turn");
    const hermes = read(idea.hermes);
    expect(hermes).not.toContain("asks for a yes/no; then END THE TURN");
    expect(hermes).toContain("| Raise an approval request on the Idea (`chorus_request_approval`) with the answers the step names; **END THE TURN**; do not also @mention the owner.");
    expect(hermes).toContain("On a server without that tool, post a `chorus_add_comment` on the Idea that @mentions the owner and states the question. |");
  });

  it("points at the request from the overview's list of when to @mention", () => {
    for (const tree of trees) {
      const text = read(tree.overview);
      expect(text, tree.name).not.toContain("confirm understanding with the answerer before validating");
      expect(text, tree.name).toMatch(
        /^- \*\*Elaboration completion\*\* — the confirmation before validating is an approval request, not an @mention \(see .+\); @mention the answerer only when the server has no `chorus_request_approval`$/m,
      );
    }
  });

  it("asks whether a yolo idea includes UI with a request, in the same words in every tree", () => {
    const mark = (tree: keyof typeof yolo) => {
      const line = read(yolo[tree]).split("\n").find((candidate) => candidate.startsWith("1. **Mark the idea**: "));
      if (!line) throw new Error(`${yolo[tree]}: missing the mark step`);
      return line;
    };
    const reference = mark("claude");
    expect(reference).toContain("raise an approval request on the idea (`chorus_request_approval`, with that person in `addressees`)");
    expect(reference).toContain('`ui` ("Yes, it changes a screen") and `no_ui` ("No screen changes")');
    expect(reference).toContain("On a server without `chorus_request_approval`, post a comment (`chorus_add_comment`) that @mentions that person instead.");
    for (const tree of names) {
      expect(mark(tree), tree).toBe(reference);
      // Naming a designer and waiving a design stay a comment: an answer does neither.
      expect(read(yolo[tree]), tree).toContain("This is not an approval request: only a person can name a designer or waive a design");
    }
  });

  it("uses a request for the Hermes gateway questions that have fixed answers", () => {
    const hermes = read(idea.hermes);
    expect(hermes).not.toContain("Reply a or b.");
    expect(hermes).toContain('{ id: "structured", label: "Already clear, ask the questions" }');
    expect(hermes).toContain('{ id: "brainstorm", label: "Brainstorm first" }');
    const develop = read("packages/chorus-hermes/chorus/skills/develop/SKILL.md");
    expect(develop).toContain('with the answers `write` ("Write the report") and `skip` ("No report")');
    expect(develop).not.toContain("asking whether to write the report, then end the turn and act on the reply when woken");
    expect(read("packages/chorus-hermes/chorus/skills/brainstorm/SKILL.md")).toContain("as the answer to the idea skill's approval request");
    // The OpenClaw wake for answered elaborations must not send the agent back to a comment.
    const router = readFileSync(path.join(root, "packages/openclaw-plugin/src/event-router.ts"), "utf8");
    expect(router).not.toContain("@mention the answerer");
    expect(router).toContain("as Step 5 of the idea skill describes (an approval request)");
  });
});

describe("approval request guidance in the headless wake preamble", () => {
  const cli = HEADLESS_PREAMBLE.split("\n");

  // The Hermes pytest suite compares every rendered prompt; this also catches drift where pytest is not installed.
  it("is the same text in the CLI and in the Hermes port", () => {
    const port = readFileSync(path.join(root, "packages/chorus-hermes/chorus/chorus_hermes/prompts.py"), "utf8");
    const from = port.indexOf('HEADLESS_PREAMBLE = "\\n".join([');
    const lines = [...port.slice(from, port.indexOf("])", from)).matchAll(/^\s*"(.*)",$/gm)].map((line) => line[1]);
    expect(cli.length).toBeGreaterThan(10);
    expect(lines).toEqual(cli);
  });

  it("gives the rule in one sentence group, with the comment as the fallback", () => {
    const text = cli.join(" ");
    expect(text).toContain("for one decision with fixed answers, raise an approval request (chorus_request_approval)");
    expect(text).toContain("do not also @mention the human about it");
    expect(text).toContain("for several questions or a free-text answer, open a question or elaboration round");
    expect(text).toContain("Proposal approval, task verification and deploys never use a request.");
    expect(text).toContain("If chorus_request_approval is missing, post a comment with chorus_add_comment and @mention the requester.");
    // The preamble rides every wake, so it stays one paragraph and never names the elaboration tools.
    expect(cli.filter((line) => line === "")).toHaveLength(4);
    expect(text).not.toMatch(/chorus_pm_(?:start|validate)_elaboration/);
  });
});

describe("approval request tools in docs/MCP_TOOLS.md", () => {
  const doc = readFileSync(path.join(root, "docs/MCP_TOOLS.md"), "utf8");
  const from = doc.indexOf("### Approval requests\n");
  const reference = doc.slice(from, doc.indexOf("\n---\n", from));

  it("documents the three tools and the rule", () => {
    for (const tool of TOOLS) expect(reference).toContain(`### ${tool}\n`);
    expect(reference).toContain(RULE);
  });

  it("lists every error code of the service", () => {
    const types = readFileSync(path.join(root, "src/types/approval-request.ts"), "utf8");
    const union = types.slice(types.indexOf("export type ApprovalRequestErrorCode ="), types.indexOf("/** Failure codes of"));
    const codes = [...union.matchAll(/\| "([A-Z_]+)"/g)].map((match) => match[1]);
    expect(codes).toHaveLength(8);
    for (const code of codes) expect(reference, code).toMatch(new RegExp(`^\\| \`${code}\` \\| `, "m"));
  });

  it("gives the limits the service enforces", () => {
    const rows: [string, string][] = [
      ["`question`", `at most ${APPROVAL_LIMITS.question} characters`],
      ["`options`", `${APPROVAL_LIMITS.optionsMin} to ${APPROVAL_LIMITS.optionsMax} answers`],
      ["`options[].id`", `at most ${APPROVAL_LIMITS.optionId} characters`],
      ["`options[].label`", `at most ${APPROVAL_LIMITS.optionLabel} characters`],
      ["`options[].description`", `at most ${APPROVAL_LIMITS.optionDescription} characters`],
      ["`details`", `at most ${number(APPROVAL_LIMITS.details)} characters`],
      ["`links`", `at most ${APPROVAL_LIMITS.links}`],
      ["`links[].label`", `at most ${APPROVAL_LIMITS.linkLabel} characters`],
      ["`links[].url`", `at most ${number(APPROVAL_LIMITS.linkUrl)} characters`],
      ["`addressees`", `at most ${APPROVAL_LIMITS.addressees} people`],
      ["`reference`", `at most ${APPROVAL_LIMITS.reference} characters`],
      ["Open requests on one target", `At most ${APPROVAL_LIMITS.openPerTarget}`],
      ["The answerer's note", `at most ${number(APPROVAL_LIMITS.note)} characters`],
    ];
    for (const [part, limit] of rows) {
      const row = reference.split("\n").find((line) => line.startsWith(`| ${part} |`));
      expect(row, part).toBeDefined();
      expect(row, part).toContain(limit);
    }
    expect(Object.keys(APPROVAL_LIMITS)).toHaveLength(rows.length + 1); // optionsMin and optionsMax share a row
  });
});
