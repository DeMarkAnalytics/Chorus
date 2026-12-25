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
    // The Hermes and dsh trees write their own headless routing into single steps (the idea
    // skill's confirmations, for example). Their general rules must name both cases.
    const text = (file: string) => readFileSync(path.join(root, file), "utf8");
    expect(section(trees[0].overview, "overview").replace(/\s+/g, " "))
      .toContain("Where a skill step names a Chorus channel for its question or confirmation (an @mention comment, a round), follow that step.");
    const hermes = text("packages/chorus-hermes/chorus/skills/chorus/SKILL.md");
    expect(hermes).not.toContain("an @mention comment is how you reach the human");
    expect(hermes).toContain("a skill step that names a Chorus channel for its question keeps it");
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
