import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROVAL_LIMITS } from "@/types/approval-request";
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

  it("says what to do on a server without the tools", () => {
    for (const kind of kinds) {
      expect(section(trees[0][kind], kind)).toContain("post a comment that @mentions the person instead");
    }
  });

  it("names the three tools and the limits and refusals of the service in the overview", () => {
    const overview = section(trees[0].overview, "overview");
    for (const tool of ["chorus_request_approval", "chorus_get_approval_requests", "chorus_withdraw_approval_request"]) {
      expect(overview).toContain(`\`${tool}\``);
    }
    const number = (value: number) => value.toLocaleString("en-US");
    expect(overview).toContain(`${APPROVAL_LIMITS.optionsMin}-${APPROVAL_LIMITS.optionsMax} \`options\``);
    expect(overview).toContain(`up to ${APPROVAL_LIMITS.addressees} \`{ type: "user", uuid }\``);
    expect(overview.replace(/\s+/g, " ")).toContain(
      `\`question\` ${APPROVAL_LIMITS.question} characters, a \`label\` ${APPROVAL_LIMITS.optionLabel}, ` +
      `\`details\` ${number(APPROVAL_LIMITS.details)}, \`reference\` ${APPROVAL_LIMITS.reference}, ` +
      `${APPROVAL_LIMITS.links} \`links\` (\`http\` or \`https\`), and ${APPROVAL_LIMITS.openPerTarget} open requests on one item`,
    );
    for (const code of ["DEPLOY_NOT_ALLOWED", "TARGET_CLOSED", "TOO_MANY_OPEN", "INVALID_PARAM", "CONFLICT"]) {
      expect(overview).toContain(`\`${code}\``);
    }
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
  const preambleLines = (file: string, open: string, close: string) => {
    const text = readFileSync(path.join(root, file), "utf8");
    const from = text.indexOf(open);
    const body = text.slice(from, text.indexOf(close, from));
    return [...body.matchAll(/^\s*"((?:[^"\\]|\\.)*)",$/gm)].map((line) => line[1]);
  };
  const cli = preambleLines("cli/prompts.mjs", "export const HEADLESS_PREAMBLE = [", '].join("\\n");');
  const hermes = preambleLines("packages/chorus-hermes/chorus/chorus_hermes/prompts.py", 'HEADLESS_PREAMBLE = "\\n".join([', "])");

  it("is the same text in the CLI and in the Hermes port", () => {
    expect(cli.length).toBeGreaterThan(10);
    expect(hermes).toEqual(cli);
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
    for (const tool of ["chorus_request_approval", "chorus_get_approval_requests", "chorus_withdraw_approval_request"]) {
      expect(reference).toContain(`### ${tool}\n`);
    }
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
    const number = (value: number) => value.toLocaleString("en-US");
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
