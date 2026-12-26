import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_PERMISSIONS } from "@/mcp/tools/permission-map";
import { sessionWorkflow } from "../../packages/chorus-pi/lib/lib";
import { isRoleToolAllowed } from "../../packages/chorus-pi/lib/role-policy";
import { joinAgySkill } from "./helpers/agy-skill";

// Agents record their branch and pull request only when the skill they read tells them to, so every shipped tree has the same steps.
const root = path.resolve(__dirname, "../..");
const read = (file: string) => joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));
const trees = {
  claude: (skill: string) => `public/chorus-plugin/skills/${skill}/SKILL.md`,
  codex: (skill: string) => `plugins/chorus/skills/${skill}/SKILL.md`,
  openclaw: (skill: string) => `packages/openclaw-plugin/skills/${skill}/SKILL.md`,
  hermes: (skill: string) => `packages/chorus-hermes/chorus/skills/${skill}/SKILL.md`,
  pi: (skill: string) => `packages/chorus-pi/skills/${skill}/SKILL.md`,
  kiro: (skill: string) => `public/kiro-plugin/.kiro/skills/chorus-${skill}/SKILL.md`,
  agy: (skill: string) => `public/agy-plugin/skills/chorus-${skill}/SKILL.md`,
  dsh: (skill: string) => `packages/chorus-dsh/skills/${skill}-chorus/SKILL.md`,
  standalone: (skill: string) => `public/skill/${skill}-chorus/SKILL.md`,
};
const PARTS = [
  ["develop", "### Step 5.1: Record Your Branch and Pull Request\n", /^### Step 5\.[56]: /m, "chorus_record_branch"],
  ["proposal", "### Step 3.5: List the Repositories\n", /^### Step 4: /m, "chorus_pm_set_proposal_repositories"],
  ["quick-dev", "**Branch and pull request:**", /^### Step 5: /m, "chorus_record_branch"],
] as const;

/** From `start`, which must appear once, up to the next step. */
function part(file: string, start: string, end: RegExp): string {
  const [, rest, again] = read(file).split(start);
  const length = rest?.search(end) ?? -1;
  if (length < 0 || again !== undefined) throw new Error(`${file}: expected ${JSON.stringify(start)} once, followed by the next step`);
  return start + rest.slice(0, length);
}

describe("branch and pull request steps in the shipped skills", () => {
  it.each(PARTS)("every tree has the same part in the %s skill", (skill, start, end, tool) => {
    const reference = part(trees.claude(skill), start, end);
    expect(reference).toContain(`${tool}({ `);
    for (const [name, file] of Object.entries(trees)) expect(part(file(skill), start, end), name).toBe(reference);
  });

  it("names every tool in the skill's own tool table", () => {
    for (const file of Object.values(trees)) {
      expect(read(file("develop"))).toMatch(/^\| `chorus_record_branch` \|.*\n\| `chorus_remove_branch_record` \|/m);
      expect(read(file("proposal"))).toMatch(/^\| `chorus_pm_set_proposal_repositories` \|/m);
    }
  });

  it("every overview with a permission table names the tools at their permission", () => {
    const overviews = [
      ...["claude", "codex", "openclaw", "hermes", "pi"].map((name) => trees[name as "claude"]("chorus")),
      "public/skill/chorus/SKILL.md",
      "public/agy-plugin/skills/chorus/CONTINUED.md",
      "public/kiro-plugin/.kiro/steering/chorus.md",
    ];
    for (const file of overviews) {
      const text = readFileSync(path.join(root, file), "utf8");
      expect(text, file).toMatch(/^\| `chorus_claim_task`.*`chorus_record_branch` \/ `chorus_remove_branch_record` \| `task:write` \|/m);
      expect(text, file).toMatch(/^\| `chorus_pm_create_proposal`.*`chorus_pm_set_proposal_repositories`.*\| `proposal:write` \|/m);
    }
  });

  it("the steps that a plugin gives its workers include the recording", () => {
    const claude = readFileSync(path.join(root, "public/chorus-plugin/bin/on-subagent-start.sh"), "utf8");
    const agy = readFileSync(path.join(root, "public/agy-plugin/scripts/on-session-start.sh"), "utf8");
    const worker = readFileSync(path.join(root, "packages/chorus-pi/agents/chorus-worker.md"), "utf8");
    // These hosts add nothing to a worker's prompt, so the skill has a prompt to paste.
    const pasted = (["dsh", "openclaw", "hermes"] as const).map((name) => {
      const [, prompt] = read(trees[name]("develop")).split(/\n(?:Your )?Chorus task UUID: <task-uuid>\n/);
      return prompt.slice(0, prompt.indexOf("\n```"));
    });
    for (const text of [claude, agy, sessionWorkflow("s"), worker, ...pasted]) {
      const call = text.indexOf("chorus_record_branch({ ");
      expect(call).toBeGreaterThan(text.indexOf("chorus_update_task({ "));
      expect(call).toBeLessThan(text.indexOf("chorus_report_work({"));
    }
  });

  it("a Pi worker may use the recording tools, and a reviewer may not", () => {
    for (const tool of ["chorus_record_branch", "chorus_remove_branch_record"]) {
      expect(isRoleToolAllowed("worker", tool)).toBe(true);
      expect(isRoleToolAllowed("reviewer", tool)).toBe(false);
    }
  });

  it("the tools reference gives each tool the permission that the server checks", () => {
    const reference = read("docs/MCP_TOOLS.md");
    for (const tool of ["chorus_record_branch", "chorus_remove_branch_record", "chorus_pm_set_proposal_repositories"] as const) {
      expect(reference).toContain(`| \`${tool}\` | \`${TOOL_PERMISSIONS[tool]}\` |`);
      expect(reference).toContain(`\n### ${tool}\n`);
    }
  });
});
