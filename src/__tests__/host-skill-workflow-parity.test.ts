import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { joinAgySkill } from "./helpers/agy-skill";

const root = path.resolve(__dirname, "../..");
const surfaces = [
  { name: "standalone", dir: "public/skill", prefix: "", suffix: "-chorus", specModes: false, reviewer: "public/skill/proposal-reviewer-chorus/SKILL.md" },
  { name: "claude", dir: "public/chorus-plugin/skills", prefix: "", suffix: "", specModes: true, reviewer: "public/chorus-plugin/agents/proposal-reviewer.md" },
  { name: "codex", dir: "plugins/chorus/skills", prefix: "", suffix: "", specModes: true, reviewer: "plugins/chorus/skills/chorus-proposal-reviewer/SKILL.md" },
  { name: "kiro", dir: "public/kiro-plugin/.kiro/skills", prefix: "chorus-", suffix: "", specModes: true, reviewer: "public/kiro-plugin/.kiro/agents/chorus-proposal-reviewer.json" },
  { name: "openclaw", dir: "packages/openclaw-plugin/skills", prefix: "", suffix: "", specModes: true, reviewer: "packages/openclaw-plugin/skills/proposal-reviewer/SKILL.md" },
  { name: "dsh", dir: "packages/chorus-dsh/skills", prefix: "", suffix: "-chorus", specModes: true, reviewer: "packages/chorus-dsh/skills/proposal-reviewer-chorus/SKILL.md" },
  { name: "hermes", dir: "packages/chorus-hermes/chorus/skills", prefix: "", suffix: "", specModes: true, reviewer: "packages/chorus-hermes/chorus/skills/chorus-proposal-reviewer/SKILL.md" },
  { name: "pi", dir: "packages/chorus-pi/skills", prefix: "", suffix: "", specModes: true, reviewer: "packages/chorus-pi/agents/chorus-proposal-reviewer.md" },
  { name: "agy", dir: "public/agy-plugin/skills", prefix: "chorus-", suffix: "", specModes: true, reviewer: "public/agy-plugin/agents/chorus-proposal-reviewer.md" },
] as const;

function readDocument(file: string): string {
  const text = joinAgySkill(root, file, readFileSync(path.join(root, file), "utf8"));
  if (!file.endsWith(".json")) return text;
  const parsed = JSON.parse(text) as { prompt: unknown };
  if (typeof parsed.prompt !== "string") throw new Error(`${file}: missing reviewer prompt`);
  return parsed.prompt;
}

function skillPath(surface: typeof surfaces[number], skill: string): string {
  return `${surface.dir}/${surface.prefix}${skill}${surface.suffix}/SKILL.md`;
}

function toolCalls(text: string, tool: string): string[] {
  const blocks = [...text.matchAll(/^\s*```[^\n]*\n([\s\S]*?)^\s*```/gm)];
  return blocks.flatMap((block) => [...block[1].matchAll(new RegExp(`\\b${tool}\\(\\{[\\s\\S]*?\\}\\)`, "g"))].map((call) => call[0]));
}

// Drops Markdown emphasis, code and quote marks, so `>` is gone too: write "<uuid" in a rule, not "<uuid>".
function normalized(text: string): string {
  return text.replace(/[`*>]/g, "").replace(/\s+/g, " ");
}

const dependencyRules = [
  /E-DEP-UNKNOWN/,
  /E-DEP-SELF/,
  /E-DEP-CYCLE/,
  /chorus_pm_update_task_draft/,
  /chorus_pm_validate_proposal/,
] as const;

const recoveryRules = [
  /premature/i,
  /legitimately (?:submitted|awaiting verification)/i,
  /assignee/i,
  /dependency checks/i,
  /clears.{0,30}developer.{0,20}admin acceptance marks and.{0,20}evidence/i,
  /repeat (?:Step [67]|the developer self-check)/i,
  /chorus_update_task/,
] as const;

const authoringRules = [
  ...dependencyRules,
  /implementation, verification, docs, or other/,
  /omitting kind on update preserves the existing value/i,
  /not copied to materialized Tasks/i,
  /returned by chorus_pm_add_task_draft in this same proposal/,
  /E-DEP-SELF.{0,80}remove.{0,70}dependsOnDraftUuids/i,
  /E-DEP-CYCLE.{0,110}remove or redirect edges/i,
  /Revalidate after repairs and resolve all errors before chorus_pm_submit_proposal/,
  /I-KIND.{0,25}no draft declares a kind/,
  /W-IMPL.{0,100}none is implementation/,
  /Neither advisory blocks submission/,
  /justified docs-only or verification-only proposal is valid/i,
  /never fabricate implementation tasks/i,
] as const;

const reviewerRules = [
  ...dependencyRules,
  /actual dependsOnDraftUuids graph/,
  /every UUID must belong to this proposal, no self edges, no cycles/,
  /are blocking errors/,
  /I-KIND/,
  /W-IMPL/,
  /advisory, not automatic BLOCKERs/,
  /scope requires new implementation and no task covers it, raise a BLOCKER/,
  /Allow justified docs-only or verification-only proposals/,
  /Never fabricate an implementation task/,
  /do not edit drafts as the reviewer/,
] as const;

// ----- Design during the brainstorm (projects that require a design) -----

/** Text from `start` up to the next line matching `end`; throws when either is missing. */
function section(text: string, start: string, end: RegExp): string {
  const from = text.indexOf(start);
  if (from < 0) throw new Error(`missing section: ${start}`);
  const rest = text.slice(from + start.length);
  const to = rest.search(end);
  if (to < 0) throw new Error(`section never ends: ${start}`);
  return start + rest.slice(0, to);
}

const designSections = {
  idea: (text: string) => section(text, "### Step 4.6: Design the UI During the Discussion", /^### Step 5: /m),
  proposal: (text: string) => section(text, "### Proposals for UI ideas (projects that require a design)", /^### Linking designs /m),
  develop: (text: string) => section(text, "#### Design tasks (for the designer)", /^#### Live editing |^### Step 5: /m),
  yolo: (text: string) => section(text, "#### Step 1.25: UI Ideas in Projects That Require a Design", /^#### Step 1\.3: /m),
} as const;
const designSkills = Object.keys(designSections) as (keyof typeof designSections)[];

const designIdeaRules = [
  /chorus_get_project returns requireDesign and designerAgent/,
  /When requireDesign is false, skip this step/,
  /chorus_edit_idea\(\{ ideaUuid: "<idea-uuid", includesUi: true \}\)/,
  /E-UI-MARK/,
  /only after a person has picked a direction/,
  /If designerAgent is null, ask a person/,
  /Never choose a designer yourself/,
  /description cannot be changed later/,
  /This is the idea's only proposal/,
  /Pass proposalUuid and isDesign: true\. Never pass ideaUuid/,
  /chorus_pm_assign_task/,
  /Keep the elaboration open/,
  /verified only after the proposal is approved/,
  /Design task template/,
  /Draft: <idea title/,
  /\| Screen \| New or changed \| States needed \|/,
  /Light, Dark, <each of mobile, empty and error that the change affects/,
  /Draw every new or changed screen in Light and Dark, plus the mobile, empty and error states the change affects\. Give a reason for each state you leave out/,
  /If the app has only one theme, say so in the report instead/,
  /OpenSpec change slug: <slug or Spec-lite: \.chorus\/specs\/<slug\//,
] as const;

// The order an agent must follow; each marker must come after the one before it.
const designIdeaOrder = ["Mark the idea.", "Wait for a direction.", "Create the draft proposal.", "Create the design task on that proposal", "Keep the elaboration open."] as const;
const designProposalOrder = ["Reuse the draft proposal", "Wait for the designer.", "Check the design against the brief.", "Put the design table in the tech design", "Add the copy task.", "Validate and submit"] as const;
const designDevelopOrder = ["Read the brief", "Create the draft file on the proposal", "Save, link and capture.", "Report", "Self-check and submit"] as const;

// The frame list can leave out nested frames and components, so each skill says they are linked by address.
const nestedFrameRules = [
  /may (?:list|show) only (?:a file's )?top-level frames/,
  /a nested frame or a component can still be linked by its address/i,
  /pass <file externalId\/<layer id \(for example [0-9a-f-]{36}\/12:34\), or the file link's url followed by #node=<layer id, as urlOrId/,
] as const;

const designProposalRules = [
  ...nestedFrameRules,
  // The default page holds 20 proposals; a draft past it would be missed and a second one created.
  /status: "draft", pageSize: 100 \}\), reading every page until you have seen total proposals/,
  /If a draft exists for this idea, reuse it and skip this create/,
  /When requireDesign is false, skip this section/,
  /Never create a second proposal for the idea/,
  /do not submit until the designer has submitted the design task/,
  /Do not verify the design task/,
  /the person approves the design once, together with the plan/,
  /\| Screen \| State \| Frame \| Notes \|/,
  /If the app has only one theme, say so under the table/,
  /copy the approved frames from the draft file into the official design/,
  /E-UI-MARK/,
  /E-DESIGN-MISSING/,
  /E-DESIGN-CAPTURE/,
  /E-DESIGN-IDEA-DELETED/,
  /I-DESIGN-WAIVED/,
  /You cannot waive a design/,
  /ask a person in a comment and wait/,
] as const;

const designDevelopRules = [
  /It sits on a draft proposal/,
  /chorus_design_create\(\{ providerId: "<id", title: "Draft: <idea title", proposalUuid: "<draft-proposal-uuid" \}\)/,
  /Never draw unapproved work in the official design/,
  /chorus_design_list_assets/,
  /chorus_design_link/,
  ...nestedFrameRules,
  /chorus_design_snapshot/,
  /\| Screen \| State \| Frame \|/,
  /verified only after the proposal is approved/,
  /The steps after submitting, or a reminder from your host, may say to go on to verification/,
  /For a design task, stop after the review instead/,
  /pinnedSnapshot\.trigger === "proposal_approve"/,
  /pinnedSnapshot\.imageUrl/,
  /GET \/api\/design\/snapshots\/\[uuid\] \(snapshot\.tokens and snapshot\.code\)/,
] as const;

const designReviewerRules = [
  /Design coverage \(projects that require a design\)/,
  /check each input idea's includesUi against the PRD/,
  /the idea is marked false, raise a BLOCKER/,
  /compare the design table in the tech design with the PRD/,
  /must be drawn in Light and in Dark, and in each mobile, empty and error state that the change affects/,
  /or is listed as left out with a reason/,
  /For an app with only one theme, the table says so instead/,
  /A screen, theme or affected state that is neither drawn nor explained is a BLOCKER/,
  /Skip this check when requireDesign is false/,
  /your host lets a reviewer call it; otherwise rely on the table/,
] as const;

// One sentence, shared by the yolo, orchestrate and review skills and by the server's Team message.
const yoloDesignRule = /In a project that requires a design(?: \(requireDesign on chorus_get_project\))?, a person approves a proposal that includes UI(?: \(includesUi on an input idea\))?, even under YOLO; never try to waive a design/i;

const designYoloRules = [
  yoloDesignRule,
  /When requireDesign is false, skip this step: yolo is unchanged/,
  /chorus_create_tasks with proposalUuid and isDesign: true, never ideaUuid/,
  /Never create a second proposal/,
  /do not call chorus_admin_approve_proposal/,
  /asks for approval of the plan and the design, then end the turn/,
  /Never draw the design yourself, never choose a designer/,
  /replace the approve call below with the stop in Step 1\.25/,
  // Team-managed ideas: the approval and verification bullets above the unmanaged workflow.
  /is always approved by a person, even under YOLO: see Step 1\.25/,
  /A design task \(isDesign\) is verified only after its proposal is approved/,
  /from Step 1\.4 on, use this one and skip the create call/,
] as const;

// The Team review routing text must not grant what the Design gate withholds.
const designOrchestrateRules = [
  yoloDesignRule,
  /existing permissions; the Design gate below is the exception/,
  /a proposal that includes UI is approved by a person even under YOLO \(the Design gate below\)/,
  /it does not count in the last-task check/,
  /Design tasks \(isDesign\) do not count here: see the Design gate below/,
  /A design task \(isDesign\) is verified only after its proposal is approved/,
] as const;
const designReviewRules = [
  yoloDesignRule,
  /The Design gate below applies to managed work too/,
  /Do not call chorus_admin_approve_proposal for such a proposal on your own authority: ask the proposal's human owner once/,
  /Verify a design task \(isDesign\) only after its proposal is approved/,
  /a design task \(isDesign\) whose proposal is not approved yet is not verified now\. On PASS, wait/,
  /A FAIL is reopened as usual/,
  /DESIGN_CHECK_FAILED/,
] as const;

function outOfOrder(text: string, markers: readonly string[]): string[] {
  const positions = markers.map((marker) => text.indexOf(marker));
  return markers.filter((_, index) => positions[index] < 0 || (index > 0 && positions[index] <= positions[index - 1]));
}

const designToolNames = /openpencil|open-pencil|figma|penpot|pen\.dev|\.pen\b/i;

function missingRules(text: string, rules: readonly RegExp[]): string[] {
  const flat = normalized(text);
  return rules.filter((rule) => !rule.test(flat)).map(String);
}

function reportErrors(text: string): string[] {
  return toolCalls(text, "chorus_report_work").filter((call) => /["']?status["']?\s*:/.test(call));
}

function kindErrors(text: string): string[] {
  return toolCalls(text, "chorus_pm_add_task_draft").filter((call) => !/["']?kind["']?\s*:\s*["'](?:implementation|verification|docs|other)["']/.test(call));
}

describe("host skill workflow parity", () => {
  it("pins all nine hosts and their existing authoring paths", () => {
    expect(new Set(surfaces.map((surface) => surface.name)).size).toBe(9);
    expect(surfaces.flatMap((surface) => surface.specModes ? ["proposal", "yolo", "openspec-aware", "spec-lite"] : ["proposal", "yolo"])).toHaveLength(34);
  });

  for (const surface of surfaces) {
    describe(surface.name, () => {
      for (const skill of ["develop", "quick-dev", "yolo"]) {
        it(`${skill} reports without status and documents safe recovery`, () => {
          const text = readDocument(skillPath(surface, skill));
          expect(toolCalls(text, "chorus_report_work").length).toBeGreaterThan(0);
          expect(reportErrors(text)).toEqual([]);
          expect(missingRules(text, recoveryRules)).toEqual([]);
          expect(text).toContain("in_progress -> to_verify");
          expect(toolCalls(text, "chorus_report_criteria_self_check").length).toBeGreaterThan(0);
          expect(toolCalls(text, "chorus_submit_for_verify").length).toBeGreaterThan(0);
        });
      }

      const authoringSkills = surface.specModes ? ["proposal", "yolo", "openspec-aware", "spec-lite"] : ["proposal", "yolo"];
      for (const skill of authoringSkills) {
        it(`${skill} has classified drafts and actionable validation`, () => {
          const text = readDocument(skillPath(surface, skill));
          const calls = toolCalls(text, "chorus_pm_add_task_draft");
          expect(calls.length).toBeGreaterThan(0);
          expect(kindErrors(text)).toEqual([]);
          expect(calls.some((call) => /acceptanceCriteriaItems:\s*\[\s*\{\s*description:/.test(call))).toBe(true);
          expect(missingRules(text, authoringRules)).toEqual([]);
          expect(toolCalls(text, "chorus_pm_update_task_draft").some((call) => call.includes("dependsOnDraftUuids") && !/\bkind\s*:/.test(call))).toBe(true);
        });
      }

      it("proposal reviewer checks actual coverage and allows justified exceptions", () => {
        expect(missingRules(readDocument(surface.reviewer), reviewerRules)).toEqual([]);
      });

      it("idea skill designs the UI during the discussion, in order", () => {
        const whole = readDocument(skillPath(surface, "idea"));
        const text = designSections.idea(whole);
        expect(missingRules(text, designIdeaRules)).toEqual([]);
        expect(outOfOrder(text, designIdeaOrder)).toEqual([]);
        // The brainstorm step can resolve the elaboration, so it must point ahead to Step 4.6.
        expect(outOfOrder(whole, ["### Step 4.5", "read Step 4.6 before you resolve the elaboration", "### Step 4.6: Design the UI During the Discussion"])).toEqual([]);
        expect(toolCalls(text, "chorus_create_tasks").some((call) => /proposalUuid:/.test(call) && /isDesign: true/.test(call) && !/ideaUuid/.test(call))).toBe(true);
      });

      it("proposal skill reuses the draft, adds the design table and the copy task, then submits", () => {
        const whole = readDocument(skillPath(surface, "proposal"));
        const text = designSections.proposal(whole);
        expect(missingRules(whole, designProposalRules)).toEqual([]);
        expect(outOfOrder(text, designProposalOrder)).toEqual([]);
        // The reuse warning must come before the create call an agent would otherwise run.
        expect(outOfOrder(whole, ["reuse it and skip this create", "chorus_pm_create_proposal({"])).toEqual([]);
      });

      it("develop skill covers the designer's task and the builder's read of the approved design", () => {
        const whole = readDocument(skillPath(surface, "develop"));
        expect(missingRules(whole, designDevelopRules)).toEqual([]);
        expect(outOfOrder(designSections.develop(whole), designDevelopOrder)).toEqual([]);
      });

      it("proposal reviewer blocks a screen or state that is neither drawn nor explained", () => {
        const reviewer = readDocument(surface.reviewer);
        expect(missingRules(reviewer, designReviewerRules)).toEqual([]);
        expect(missingRules(reviewer.replaceAll("neither drawn nor explained", "not drawn"), designReviewerRules).length).toBeGreaterThan(0);
      });

      it("yolo, orchestrate and review carry the same design approval rule", () => {
        const yolo = readDocument(skillPath(surface, "yolo"));
        expect(missingRules(yolo, designYoloRules)).toEqual([]);
        expect(missingRules(readDocument(skillPath(surface, "orchestrate")), designOrchestrateRules)).toEqual([]);
        expect(missingRules(readDocument(skillPath(surface, "review")), designReviewRules)).toEqual([]);
        expect(missingRules(yolo.replaceAll("even under YOLO", "unless YOLO applies"), designYoloRules).length).toBeGreaterThan(0);
        // A host tip that says yolo never asks the owner (Hermes has one) must name this stop.
        for (const line of yolo.split("\n").filter((entry) => /never asks the owner/.test(entry))) expect(line).toMatch(/Step 1\.25/);
      });

      it("names no design tool in the new sections, and words them as the first host does", () => {
        for (const skill of designSkills) {
          const text = designSections[skill](readDocument(skillPath(surface, skill)));
          expect(text, skill).not.toMatch(designToolNames);
          // The develop section ends in older, host-specific text; the other three are new throughout.
          if (skill !== "develop") expect(text, skill).toBe(designSections[skill](readDocument(skillPath(surfaces[0], skill))));
        }
      });

      it("detects reintroduced report status in this host", () => {
        const text = readDocument(skillPath(surface, "develop"));
        const regressed = text.replace("chorus_report_work({", 'chorus_report_work({ status: "to_verify",');
        expect(reportErrors(regressed)).toHaveLength(1);
      });

      it("detects missing task kinds even with unrelated reviewer-kind text", () => {
        const text = readDocument(skillPath(surface, "yolo"));
        const regressed = text.replace(/\bkind:\s*"(?:implementation|verification|docs|other)",?/g, "") + '\nReviewer kind = proposal | task | code';
        expect(kindErrors(regressed).length).toBeGreaterThan(0);
      });

      it("detects removed recovery evidence and reviewer exception guidance", () => {
        const develop = readDocument(skillPath(surface, "develop"));
        expect(missingRules(develop.replaceAll("evidence", "details"), recoveryRules).length).toBeGreaterThan(0);
        const reviewer = readDocument(surface.reviewer);
        expect(missingRules(reviewer.replaceAll("Allow justified docs-only or verification-only proposals", "Reject non-implementation proposals"), reviewerRules).length).toBeGreaterThan(0);
        expect(missingRules(reviewer.replaceAll("E-DEP-CYCLE", "dependency warning"), reviewerRules).length).toBeGreaterThan(0);
      });
    });
  }

  it("the Team message for a submitted proposal carries the same design approval rule", () => {
    expect(readDocument("src/services/notification-listener.ts")).toMatch(yoloDesignRule);
  });

  it("every Chorus tool named in the design text is registered, and its fields, issue ids and route exist", () => {
    const tools = readdirSync(path.join(root, "src/mcp/tools")).filter((file) => file.endsWith(".ts"))
      .map((file) => readDocument(`src/mcp/tools/${file}`)).join("\n");
    const named = new Set<string>();
    for (const surface of surfaces) {
      const texts = designSkills.map((skill) => designSections[skill](readDocument(skillPath(surface, skill))));
      const line = (file: string, start: RegExp) => {
        const found = readDocument(file).match(start)?.[0];
        if (!found) throw new Error(`${file}: missing ${start}`);
        return found;
      };
      texts.push(line(surface.reviewer, /Design coverage[^\n]*/));
      for (const skill of ["orchestrate", "review"]) texts.push(line(skillPath(surface, skill), /\*\*Design gate[^\n]*/));
      for (const tool of texts.join("\n").matchAll(/\bchorus_[a-z_]+\b/g)) named.add(tool[0]);
    }
    expect(named.size).toBeGreaterThan(15);
    for (const tool of named) expect(tools, tool).toContain(`"${tool}"`);

    const gate = readDocument("src/services/design-plugins/design-gate.service.ts");
    for (const issue of ["E-UI-MARK", "E-DESIGN-MISSING", "E-DESIGN-CAPTURE", "E-DESIGN-IDEA-DELETED", "I-DESIGN-WAIVED", "DESIGN_CHECK_FAILED"]) expect(gate, issue).toContain(issue);
    expect(tools).toMatch(/includesUi: z\.boolean\(\)/);
    expect(tools).toMatch(/isDesign: z\.boolean\(\)/);
    const settings = readDocument("src/services/design-plugins/project-design.service.ts");
    for (const field of ["requireDesign", "designerAgent"]) expect(settings, field).toMatch(new RegExp(`\\b${field}\\b`));
    expect(readDocument("src/services/proposal.service.ts")).toMatch(/\bdesignWaiver\b/);
    const snapshots = readDocument("src/services/design-plugins/snapshot.service.ts");
    for (const field of ["trigger", "sourceSavedAt", "imageUrl", "tokens", "code"]) expect(snapshots, field).toMatch(new RegExp(`\\b${field}\\b`));
    expect(snapshots).toContain('"proposal_approve"');
    expect(readDocument("src/services/design-plugins/link-row.ts") + readDocument("src/services/design-plugins/link.service.ts")).toMatch(/pinnedSnapshot/);
    // GET /api/design/snapshots/[uuid] returns { snapshot } with tokens and code.
    const route = readDocument("src/app/api/design/snapshots/[uuid]/route.ts");
    for (const name of ["GET", "snapshot", "getSnapshot"]) expect(route, name).toMatch(new RegExp(`\\b${name}\\b`));
  });

  it("ignores explanatory warnings and legitimate review-list status filters", () => {
    const text = 'Do not call `chorus_report_work({ status: "to_verify" })` before submitting.\n\n```js\nchorus_list_tasks({ status: "to_verify" })\nchorus_report_work({ report: "Done", taskUuid: "task" })\n```';
    expect(toolCalls(text, "chorus_report_work")).toHaveLength(1);
    expect(reportErrors(text)).toEqual([]);
  });

  it.each([
    'chorus_report_work({ taskUuid: "task", status: "to_verify" })',
    "chorus_report_work({\n  taskUuid: 'task',\n  status: 'to_verify'\n})",
    'chorus_report_work({ "status": "to_verify", "taskUuid": "task" })',
  ])("detects single-line, multiline and quoted status keys: %s", (call) => {
    expect(reportErrors(`\`\`\`\n${call}\n\`\`\``)).toHaveLength(1);
  });

  it("rejects an invalid kind and a kind mention outside the add payload", () => {
    expect(kindErrors('```\nchorus_pm_add_task_draft({ kind: "build" })\n```')).toHaveLength(1);
    expect(kindErrors('kind: "implementation"\n```\nchorus_pm_add_task_draft({ title: "Missing classification" })\n```')).toHaveLength(1);
  });
});
