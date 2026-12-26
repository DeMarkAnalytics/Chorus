import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_PERMISSIONS } from "@/mcp/tools/permission-map";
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

  it("the tools reference gives each tool the permission that the server checks", () => {
    const reference = read("docs/MCP_TOOLS.md");
    for (const tool of ["chorus_record_branch", "chorus_remove_branch_record", "chorus_pm_set_proposal_repositories"] as const) {
      expect(reference).toContain(`| \`${tool}\` | \`${TOOL_PERMISSIONS[tool]}\` |`);
      expect(reference).toContain(`\n### ${tool}\n`);
    }
  });
});
