import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const surfaces = [
  { dir: "public/chorus-plugin/skills", suffix: "", reviewer: (kind: string) => `public/chorus-plugin/agents/${kind}-reviewer.md` },
  { dir: "public/skill", suffix: "-chorus", reviewer: (kind: string) => `public/skill/${kind}-reviewer-chorus/SKILL.md` },
];

function protocol(text: string): string {
  return text.split("## Team review routing\n")[1]?.split("## Independent review")[0] ?? "";
}

const routingRules = [
  "Only the current active orchestrator requests reviews for a managed Idea",
  "the agent verifying the last task asks for whole-Idea review",
  "On `requested`, end the turn without polling",
  "On `self_review`, start the matching read-only reviewer sub-agent",
  "If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once",
  "excluding the authors and caller",
  "same turn",
  "end the turn",
  "never start a line with `VERDICT:`",
  "all tasks across every proposal",
  "plus Quick Tasks linked directly to the Idea",
  "after dispatching any other reviews due in this turn",
  "in parallel with task reviews",
  "avoid a duplicate whole-Idea review",
  "current-round PASS / PASS WITH NOTES",
  "one comment @mentioning the human owner to request approval",
  "does **not** approve",
  "chorus_create_tasks",
  "current approved proposal",
  "stable finding IDs",
  "Chorus allows **3 rounds per entity**",
  "If routing is unavailable, use the configured local limit (0 = unlimited)",
  "A Chorus round-limit rejection never triggers local fallback",
  "stop automation",
  "No acknowledgement mentions",
  "Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`",
  "`targetType` is `proposal`, `task` or `idea` (the whole-Idea code review)",
  "posts the `Team review request — <kind>, round N` envelope",
  "one reviewer @mention",
  "A plain comment never opens a review session",
];

const receiverRules = [
  "MUST load the matching installed proposal/task/code reviewer instructions",
  "Read the full request for kind, round, target, protocol, PASS/FAIL recipients and request ID",
  "ask the requester for a corrected request and stop without a verdict",
  "exactly one plain final line at column 1",
  "`VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`",
  "mention only its named recipient for the outcome, including on unmanaged Ideas",
  "pass its ID as `reviewRequestUuid` to `chorus_add_comment`",
  "For a legacy request with no ID or a local sub-agent review, omit that field",
  "Remain read-only; no lifecycle writes",
];

function missing(text: string): string[] {
  return [...routingRules, ...receiverRules].filter((rule) => !text.includes(rule));
}

describe("Claude Code and standalone Team review documentation", () => {
  for (const surface of surfaces) {
    const skill = (name: string) => `${surface.dir}/${name === "chorus" ? name : name + surface.suffix}/SKILL.md`;

    it(`${surface.dir} documents the complete routing protocol`, () => {
      const text = protocol(read(skill("orchestrate")));
      expect(missing(text)).toEqual([]);
      expect(text).toContain("| Proposal | Current Idea orchestrator | Product delegate (`productAgentUuid`), else orchestrator |");
      expect(text).toContain("| Task | Current Idea orchestrator (to verify) | Task developer (logical assignee, not instance UUID) |");
      expect(text).toContain("| Whole Idea | Current Idea orchestrator | Current Idea orchestrator |");
      expect(text).toContain("not individual task verification");
      expect(text).toContain("paused");
      const links = [...text.matchAll(/\[(proposal|task|code) reviewer protocol\]\(([^)]+)\)/g)];
      expect(links.map((link) => link[1])).toEqual(["proposal", "task", "code"]);
      for (const link of links) {
        const resolved = path.resolve(root, path.dirname(skill("orchestrate")), link[2]);
        expect(resolved).toBe(path.resolve(root, surface.reviewer(link[1])));
        expect(existsSync(resolved)).toBe(true);
      }
    });

    for (const name of ["review", "yolo", "chorus"]) {
      it(`${surface.dir}/${name} references the managed protocol`, () => {
        expect(read(skill(name))).toContain(`../orchestrate${surface.suffix}/SKILL.md#team-review-routing`);
        expect(read(skill(name))).toContain("without `reviewerUuid`");
        for (const rule of receiverRules) expect(read(skill(name)), rule).toContain(rule);
        expect(read(skill(name))).toContain("Call `chorus_request_review({ targetType, targetUuid, round })`");
        expect(read(skill(name))).toContain("A request must never start a line with `VERDICT:`");
      });
    }

    for (const kind of ["proposal", "task", "code"]) {
      it(`${surface.dir}/${kind} reviewer stays read-only and routes one verdict`, () => {
        const text = read(surface.reviewer(kind)).split("## Team reviewer\n")[1]?.split("REVIEW PROCEDURE")[0].split("## Review Procedure")[0] ?? "";
        expect(text).toContain("exactly one VERDICT comment per round");
        expect(text).toContain("exactly one @mention of only the routed target");
        expect(text).toContain("never reject, reopen, approve, verify or create tasks");
        expect(text).toContain("3 rounds per entity");
        expect(text).toContain("chorus_get_idea_team_context");
        for (const rule of receiverRules) expect(text, rule).toContain(rule);
      });
    }
  }

  it("preserves protocol parity apart from host-specific self-review mechanics", () => {
    const normalize = (text: string) => text
      .replace(/run the matching .*? as a fresh read-only sub-agent/, "run the matching reviewer as a fresh read-only sub-agent")
      .replace(/(\[(?:proposal|task|code) reviewer protocol\])\([^)]+\)/g, "$1(HOST_PATH)")
      .replace(/ If the harness has no sub-agent primitive,.*?routed VERDICT\./, "");
    expect(normalize(protocol(read("public/skill/orchestrate-chorus/SKILL.md"))))
      .toBe(normalize(protocol(read("public/chorus-plugin/skills/orchestrate/SKILL.md"))));
  });

  it("detects missing routing and approval rules", () => {
    const text = protocol(read("public/chorus-plugin/skills/orchestrate/SKILL.md"));
    for (const rule of [...routingRules, ...receiverRules]) expect(missing(text.replaceAll(rule, "removed"))).toContain(rule);
  });

  it("aligns every Claude skill version with both manifests", () => {
    const manifest = JSON.parse(read("public/chorus-plugin/.claude-plugin/plugin.json"));
    const marketplace = JSON.parse(read(".claude-plugin/marketplace.json"));
    expect(marketplace.plugins.find((plugin: { name: string }) => plugin.name === "chorus").version).toBe(manifest.version);
    const dir = "public/chorus-plugin/skills";
    for (const name of readdirSync(path.join(root, dir))) {
      expect(read(`${dir}/${name}/SKILL.md`)).toContain(`  version: "${manifest.version}"`);
    }
  });

  it("documents review target validation and exact server reasons", () => {
    const text = read("docs/MCP_TOOLS.md").split("#### chorus_recommend_team_agent\n")[1]?.split("#### chorus_delegate_team_product")[0] ?? "";
    for (const rule of ["proposalUuid", "taskUuid", "neither", "400", "403", "review_orchestrator_subagent_fallback", "rereview_affinity", "minimum_load", "equal_candidates", "agent-authored", "mid-line"]) {
      expect(text).toContain(rule);
    }
  });
});
