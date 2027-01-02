import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_RESULTS_TO_CONFIRM } from "@/lib/design-check-counts";
import { DESIGN_CHECK_RESULTS, shownDesignsSchema } from "@/services/design-plugins/design-check.service";
import { joinAgySkill } from "./helpers/agy-skill";

// An agent learns from the review skill how to approve a proposal whose design changed, so every shipped copy says the same.
const root = path.resolve(__dirname, "../..");
const surfaces = [
  { name: "Claude Code", dir: "public/chorus-plugin/skills", prefix: "", suffix: "" },
  { name: "Standalone", dir: "public/skill", prefix: "", suffix: "-chorus" },
  { name: "Codex/TRAE", dir: "plugins/chorus/skills", prefix: "", suffix: "" },
  { name: "OpenClaw", dir: "packages/openclaw-plugin/skills", prefix: "", suffix: "" },
  { name: "Kiro", dir: "public/kiro-plugin/.kiro/skills", prefix: "chorus-", suffix: "" },
  { name: "Pi", dir: "packages/chorus-pi/skills", prefix: "", suffix: "" },
  { name: "dsh", dir: "packages/chorus-dsh/skills", prefix: "", suffix: "-chorus" },
  { name: "Hermes", dir: "packages/chorus-hermes/chorus/skills", prefix: "", suffix: "" },
  { name: "agy", dir: "public/agy-plugin/skills", prefix: "chorus-", suffix: "" },
];
type Surface = (typeof surfaces)[number];

function skill(surface: Surface, name: string): string {
  const file = `${surface.dir}/${surface.prefix}${name}${surface.suffix}/SKILL.md`;
  return joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));
}

const START = "**Refused with `DESIGN_CHANGED`:**";
const END = "**Reject:**\n";
/** From the refusal to the reject step. "" when one of them is missing, appears twice or comes in the wrong order. */
function refusalStep(text: string): string {
  const pieces = text.split(START);
  return pieces.length === 2 && pieces[1].split(END).length === 2 ? pieces[1].split(END)[0] : "";
}
const pinLines = (text: string) => text.split("\n").filter((line) =>
  line.startsWith("- **A design that changes after the submission") || line.startsWith("- Submission and approval both pin"));

const canonical = refusalStep(skill(surfaces[0], "review"));
const canonicalPins = pinLines(skill(surfaces[0], "proposal"));

describe("approving a proposal whose design changed, in the skills of all nine copies", () => {
  it.each(surfaces)("$name: the review skill explains the refusal between approve and reject", (surface) => {
    const text = skill(surface, "review");
    expect(canonical.length).toBeGreaterThan(1500);
    expect(refusalStep(text)).toBe(canonical);
    expect(text.indexOf("**Approve:**\n")).toBeGreaterThan(-1);
    expect(text.indexOf(START)).toBeGreaterThan(text.indexOf("**Approve:**\n"));
  });

  it.each(surfaces)("$name: the proposal skill says what the approver sees and which picture is approved", (surface) => {
    expect(canonicalPins).toHaveLength(2);
    expect(pinLines(skill(surface, "proposal"))).toEqual(canonicalPins);
  });

  it.each(surfaces)("$name: yolo points to the review skill where it approves", (surface) => {
    const text = skill(surface, "yolo");
    const pointer = "If the approval is refused with `DESIGN_CHANGED`, follow step A4 of the review skill.";
    expect(text.split(pointer)).toHaveLength(2);
    expect(skill(surface, "review")).toContain("#### A4: Approve or Reject\n");
  });

  it.each(surfaces)("$name: no skill speaks of a capture or snapshot that an approval takes", (surface) => {
    const files = readdirSync(path.join(root, surface.dir), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".md"));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      expect(readFileSync(path.join(root, surface.dir, file), "utf8"), file).not.toMatch(/approval (capture|snapshot)|approval (takes|captures|draws)/i);
    }
  });

  it("sorts the results as the server does", () => {
    const [needed, free] = canonical.match(/These need your confirmation:([\s\S]*?)\. (`same`[\s\S]*?) do not\./)!.slice(1);
    const named = (text: string) => DESIGN_CHECK_RESULTS.filter((result) => text.includes(`\`${result}\``)).sort();
    expect(named(needed)).toEqual([...DESIGN_RESULTS_TO_CONFIRM].sort());
    expect([...named(needed), ...named(free)].sort()).toEqual([...DESIGN_CHECK_RESULTS].sort());
  });

  it("shows a confirmedDesigns list that the server accepts, also for a removed design", () => {
    const list = canonical.match(/confirmedDesigns: (\[[\s\S]*?\n {5}\])/)![1];
    const uuid = "00000000-0000-4000-8000-000000000001";
    const seen = new Function(`return ${list.replace(/"<[^>]+>"/g, `"${uuid}"`)}`)();
    expect(shownDesignsSchema.parse({ seen, confirmed: true }).seen).toEqual([
      { linkUuid: uuid, snapshotUuid: uuid, result: "changed" },
      { linkUuid: uuid, snapshotUuid: null, result: "removed" },
    ]);
  });
});
