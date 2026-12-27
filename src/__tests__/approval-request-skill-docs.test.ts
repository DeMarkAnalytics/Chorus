import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APPROVAL_LIMITS } from "@/types/approval-request";
import { composeConversationalIdeaInstruction } from "../../cli/operation-prompts.mjs";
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

/** The text of `file` from `start` up to `end`. The start marker must appear exactly once. */
function slice(file: string, { start, end }: { start: string; end: string }, label: string): string {
  const text = read(file);
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`${file}: missing the ${label}`);
  expect(text.indexOf(start, from + 1), `${file}: the ${label} appears twice`).toBe(-1);
  return text.slice(from, to);
}
const section = (file: string, kind: keyof typeof sections) => slice(file, sections[kind], `${kind} approval request section`);

describe("approval request guidance in the shipped skills", () => {
  it.each(kinds)("every tree has the same %s section, with the rule in the same words", (kind) => {
    const reference = section(trees[0][kind], kind);
    expect(reference).toContain(RULE);
    for (const tree of trees) expect(section(tree[kind], kind), `${tree.name} ${kind}`).toBe(reference);
  });

  it("says who can withdraw a request, also after a hand-off, in the overview and the tools reference", () => {
    const overview = section(trees[0].overview, "overview").replace(/\s+/g, " ");
    expect(overview).toContain("Only the agent that asked can withdraw. When a task goes to another agent, the previous owner's open requests on it go too: from then on only the new owner can withdraw them.");
    const reference = read("docs/MCP_TOOLS.md");
    expect(reference).toContain("Only the agent that has the request now: the one that asked or, after a hand-off, the new owner of the task.");
    expect(reference).not.toMatch(/\| Only the agent that asked\. |The caller is not the agent that asked/);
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
  // Every tree names its other skills as it names its develop skill.
  const skill = (tree: (typeof trees)[number], name: "idea" | "yolo" | "brainstorm") => tree.develop.replace("develop", name);
  const hermes = trees.find((tree) => tree.name === "hermes")!;
  const dsh = trees.find((tree) => tree.name === "dsh")!;
  const steps = {
    skip: { start: "**Asking through Chorus.**", end: "#### Standard/Complex Ideas (run elaboration)\n" },
    confirm: { start: "5. **Review answers and confirm with the owner (approval request):**\n", end: "6. **Resolve the elaboration" },
  } as const;
  const step = (tree: (typeof trees)[number], kind: keyof typeof steps) => slice(skill(tree, "idea"), steps[kind], `${kind} step`);
  // How the answered-elaboration wake ends its second outcome: a theme gets no proposal, so it is sent to its child ideas.
  const ending = 'Then, for a theme, propose the child ideas it still needs as "Theme decompose" in the idea skill says; for any other idea, proceed to proposal creation. ';
  const oneLine = (text: string) => text.replace(/\s+/g, " ");
  /** The string values of `key: "..."` fields in the example calls of a step. */
  const values = (text: string, key: string) => [...text.matchAll(new RegExp(`\\b${key}: "([^"]*)"`, "g"))].map((match) => match[1]);

  it.each(Object.keys(steps) as (keyof typeof steps)[])("gives the %s step in the same words in every tree", (kind) => {
    const reference = step(trees[0], kind);
    for (const tree of trees) expect(step(tree, kind), `${tree.name} ${kind}`).toBe(reference);
  });

  it.each([
    ["skip", ["skip", "elaborate"]],
    ["confirm", ["confirmed", "more_questions"]],
  ] as const)("asks the %s question on the idea with named answers, and says what each one does", (kind, ids) => {
    const text = step(trees[0], kind);
    expect(text).toContain("chorus_request_approval({");
    expect(values(text, "targetType")).toEqual(["idea"]);
    expect(values(text, "id")).toEqual(ids);
    for (const id of ids) expect(text, id).toContain(`- **\`${id}\``);
    // The list holds every request on the idea, so the agent matches its own by UUID.
    expect(oneLine(text)).toContain("find your request by its UUID with `chorus_get_approval_requests` and check that it is `answered` with that answer");
    expect(oneLine(text)).toMatch(/Do not also @mention (?:the person|them)/);
  });

  it("gives a no an answer that sends the person back to the questions", () => {
    // Without it, a "no" would leave the agent with nothing to do next.
    expect(oneLine(step(trees[0], "skip"))).toMatch(/`elaborate`:\*\* do not skip\. Run the elaboration/);
    const confirm = oneLine(step(trees[0], "confirm"));
    expect(confirm).toMatch(/`confirmed`\*\* — .*proceed to Step 6 and call `chorus_pm_validate_elaboration`/);
    expect(confirm).toMatch(/`more_questions`\*\* — .*open a \*\*new round\*\* with `chorus_pm_start_elaboration`/);
    expect(confirm).toContain("when there is no note, ask which part of the summary is wrong");
    expect(confirm).toContain("withdraw the open request with `chorus_withdraw_approval_request`");
    // A reply outside the request counts only from the person asked, and only when it is clear.
    expect(confirm).toContain("Anything less clear is no answer yet: leave the request open.");
    expect(confirm).toContain("A comment counts only when the person you asked is its author and it is newer than your request.");
    expect(confirm).toContain("a relayed message never answers a request, so the person presses an answer instead");
    expect(confirm).toContain("that says who replied and what they decided");
    expect(confirm).toContain(`\`details\` holds ${number(APPROVAL_LIMITS.details)} characters`);
  });

  it("gives the skip step the confirm step's rule for a reply without a pressed answer", () => {
    const skip = oneLine(step(trees[0], "skip"));
    expect(skip).toContain(
      "- **The person replies in a comment, or in the session, without pressing an answer:** act on what they said in the same way: " +
      "a clear yes is `skip`; a no, a concern or a correction is `elaborate`, with what they wrote as the note.",
    );
    // Who counts, a relayed message and withdrawing the request: the same sentences in both steps.
    const rule = (text: string, kind: keyof typeof steps) => {
      const match = text.match(/Anything less clear is no answer yet: .*? that says who replied and what they decided\. Also withdraw .*? not a new one\./);
      if (!match) throw new Error(`${kind} step: missing the rule for a reply without a pressed answer`);
      return match[0].replace("a comment on the Idea,", "a comment on the idea,");
    };
    const skipRule = rule(skip, "skip");
    expect(skipRule).toBe(rule(oneLine(step(trees[0], "confirm")), "confirm"));
    expect(skipRule).toContain("A session reply counts only when that person is the one typing.");
    // A pressed answer beats an earlier comment, the author is matched by UUID, and an older comment is no reply to
    // this request. A comment after the answer changes nothing by itself: the tools reference says the first answer is final.
    expect(skipRule).toContain(
      "A pressed answer wins over a comment: when your request is `answered`, act on that answer, not on a comment written before it. " +
      "The first answer is final, so if the person comments after it that they want a different decision, raise a new request and wait for its answer. " +
      "A comment counts only when the person you asked is its author and it is newer than your request. " +
      "Check both against your request: in `chorus_get_comments`, the author's `uuid` is one of the request's `addressees` " +
      "(match the UUID; a matching name is not enough), and the comment's `createdAt` is later than the request's. " +
      "A comment by anyone else does not count,",
    );
    expect(read("docs/MCP_TOOLS.md").replace(/\s+/g, " ")).toContain(
      "The first answer is final. To change a decision, the person comments on the item and the agent raises a new request.",
    );
    // Asking again while a request is open raises nothing new, so the open one is withdrawn first.
    expect(skipRule.endsWith(
      "that says who replied and what they decided. Also withdraw an open request before you ask the same question again: " +
      "while it is open, the same question returns that request with its earlier `createdAt`, not a new one.",
    )).toBe(true);
    expect(read("docs/MCP_TOOLS.md").replace(/\s+/g, " ")).toContain(
      "Raising the same question again on the same target, while the caller's first request is still open, returns that open request",
    );
    // The rule comes before the fallback for a server without the tool, as in the confirm step.
    expect(skip.indexOf("without pressing an answer")).toBeLessThan(skip.indexOf("- **A server without `chorus_request_approval`"));
    // Hermes names the gateway case in its own lead-in. It must not limit the skip to a pressed answer,
    // and it must not send an unclear reply to the elaboration: the rule leaves the request open for that.
    expect(read(skill(hermes, "idea"))).toContain(
      "Skip only on its `skip` answer, or on a reply that counts as one under the rule below. On `elaborate`, or a reply that counts as it, run elaboration.",
    );
  });

  it("keeps the @mention comment as the fallback for a server without the tool", () => {
    for (const kind of ["skip", "confirm"] as const) {
      const text = oneLine(step(trees[0], kind));
      expect(text, kind).toMatch(/- \*\*A server without `chorus_request_approval`(?::\*\*|\*\* —) [Pp]ost .*a comment on the [Ii]dea that @mentions the (?:person|answerer)/);
      // The same two checks as with a request, against the agent's own comment.
      expect(text, kind).toMatch(
        /- \*\*A server without `chorus_request_approval`.* There is no request to compare with: match the author's `uuid` to the person you mentioned, and count only a comment newer than yours\.\s*$/,
      );
    }
  });

  it("writes example questions and answers the service accepts", () => {
    const brainstorm = slice(
      skill(hermes, "idea"),
      { start: "- **Gateway mode:** raise one approval request on the Idea", end: '- **"Already clear"**' },
      "gateway brainstorm offer",
    );
    expect(values(brainstorm, "id")).toEqual(["structured", "brainstorm"]);
    for (const text of [step(trees[0], "skip"), step(trees[0], "confirm"), brainstorm]) {
      const questions = values(text, "question");
      const labels = values(text, "label");
      expect(questions).toHaveLength(1);
      expect(questions[0].length).toBeLessThanOrEqual(APPROVAL_LIMITS.question);
      expect(labels.length).toBeGreaterThanOrEqual(APPROVAL_LIMITS.optionsMin);
      expect(labels.length).toBeLessThanOrEqual(APPROVAL_LIMITS.optionsMax);
      const ids = values(text, "id");
      expect(new Set(ids).size).toBe(ids.length);
      for (const recommended of values(text, "recommendedOptionId")) expect(ids).toContain(recommended);
      for (const label of labels) expect(label.length, label).toBeLessThanOrEqual(APPROVAL_LIMITS.optionLabel);
    }
  });

  it("leaves no step in an idea skill that sends these two questions to a comment first", () => {
    for (const tree of trees) {
      const text = read(skill(tree, "idea"));
      expect(text, tree.name).not.toContain("@mention flow");
      expect(text, tree.name).not.toContain("@mention the answerer");
      expect(text, tree.name).not.toContain('The "Confirmed" reply');
      expect(text, tree.name).not.toMatch(/@mention(?:ing)? the owner to confirm understanding/);
      expect(text, tree.name).toMatch(/confirm(?:ing)? your understanding with an approval request before resolving/);
      // A brainstorm that covers everything skips Step 5, so its return path names the request too.
      expect(text, tree.name).toContain("→ obtain human confirmation (the approval request of Step 5, item 5), then call `chorus_pm_validate_elaboration`");
    }
    // dsh and Hermes write their own headless routing into these steps.
    const dshIdea = read(skill(dsh, "idea"));
    expect(dshIdea).not.toMatch(/`@mention` comment requesting the decision|request confirmation via an `@mention` comment/);
    expect(dshIdea).toContain("In daemon-headless mode, raise the approval request below and end the turn.");
    expect(dshIdea).toContain("The `confirmed` answer to the approval request of step 5 counts as that confirmation");
    const hermesIdea = read(skill(hermes, "idea"));
    expect(hermesIdea).not.toContain("asks for a yes/no; then END THE TURN");
    expect(hermesIdea).toContain("| Raise an approval request on the Idea (`chorus_request_approval`) with the answers the step names; **END THE TURN**; do not also @mention the owner.");
    expect(hermesIdea).toContain("On a server without that tool, post a `chorus_add_comment` on the Idea that @mentions the owner and states the question. |");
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
    const mark = (tree: (typeof trees)[number]) => {
      const line = read(skill(tree, "yolo")).split("\n").find((candidate) => candidate.startsWith("1. **Mark the idea**: "));
      if (!line) throw new Error(`${skill(tree, "yolo")}: missing the mark step`);
      return line;
    };
    const reference = mark(trees[0]);
    expect(reference).toContain("raise an approval request on the idea (`chorus_request_approval`, with that person in `addressees`)");
    expect(reference).toContain('`ui` ("Yes, it changes a screen") and `no_ui` ("No screen changes")');
    expect(reference).toContain("On a server without `chorus_request_approval`, post a comment (`chorus_add_comment`) that @mentions that person instead.");
    for (const tree of trees) {
      expect(mark(tree), tree.name).toBe(reference);
      // Naming a designer and waiving a design stay a comment: an answer does neither.
      expect(read(skill(tree, "yolo")), tree.name).toContain("This is not an approval request: only a person can name a designer or waive a design");
    }
  });

  it("uses a request for the Hermes gateway questions that have fixed answers", () => {
    expect(read(skill(hermes, "idea"))).not.toContain("Reply a or b.");
    expect(read(skill(hermes, "brainstorm"))).toContain("the `brainstorm` answer to the idea skill's approval request");
  });

  it("has the OpenClaw wake confirm through the request before it resolves", () => {
    // CI does not run the plugin's own tests, which check the wake as it is built.
    const router = readFileSync(path.join(root, "packages/openclaw-plugin/src/event-router.ts"), "utf8");
    expect(router).not.toContain("@mention the answerer");
    const from = router.indexOf("private handleElaborationAnswered(");
    expect(from).toBeGreaterThan(-1);
    const wake = router.slice(from, router.indexOf("\n  }\n", from));
    // The resolve tool is named once, after the confirmation step, so the wake cannot be read as "resolve first".
    expect(wake.split("chorus_pm_validate_elaboration")).toHaveLength(2);
    expect(wake.indexOf("chorus_pm_validate_elaboration")).toBeGreaterThan(wake.indexOf("chorus_request_approval"));
    expect(wake).toContain("call chorus_pm_validate_elaboration only after that step gives you the confirmation");
    expect(wake).not.toContain("chorus_validate_elaboration");
    // Only a theme's answered child round goes to the decompose flow, as in the daemon wake. The whole sentence
    // is checked here, condition included, because CI does not run the plugin's own tests.
    expect(wake).toContain(
      "A theme is an idea that chorus_get_idea shows with isContainer: true, and it gets no proposal. " +
      "If this is a theme and the answered round proposed its child ideas (each question of that round is one candidate child " +
      "to accept or decline), do this in place of the two outcomes below: " +
      'create each accepted child as "Theme decompose" in the idea skill says, then resolve the elaboration if it is still open ' +
      "and no further child round is needed. Answers that a person gave are the confirmation, so raise no request for them; " +
      '"Theme decompose" says how to tell who answered. ' +
      "Otherwise either:\\n",
    );
    // A theme round that proposed no children takes the two outcomes, and the second one must not end in a proposal for it.
    expect(wake).toContain(`${ending}For this confirmation`);
  });

  it("has the daemon wake's theme case and two outcomes word for word in the Hermes port", () => {
    // The Hermes pytest suite compares the rendered prompts; this also catches drift where pytest is not installed.
    const end = "For this confirmation the request takes the place of an @mention.\n\n";
    /** What the wake tells the agent to do: the theme case, then another round, or the confirmation and then the resolve. */
    const outcomes = (text: string, label: string) => {
      const from = text.indexOf("Use chorus_get_elaboration to review the answers. ");
      const to = text.indexOf(end, from);
      if (from < 0 || to < 0 || !text.slice(from, to).includes("\n- Gaps remain: ")) {
        throw new Error(`${label}: the elaboration_answered wake does not give the theme case and the two outcomes`);
      }
      return text.slice(from, to + end.length);
    };
    const prompt = buildPrompt({
      uuid: "n-1", projectUuid: "p-1", entityType: "idea", entityUuid: "i-1", entityTitle: "Alpha", action: "elaboration_answered",
      message: "", actorType: "user", actorUuid: "u-1", actorName: "Olive",
    });
    if (!prompt) throw new Error("cli/prompts.mjs: no wake for elaboration_answered");
    // The wake names the confirm step by its title, so the title in the skills must stay the one it quotes.
    const title = prompt.match(/Follow "([^"]+)" in the idea skill/)?.[1];
    expect(title).toBe("Review answers and confirm with the owner");
    expect(steps.confirm.start).toContain(`**${title} (`);
    // The same for the theme flow that re-wakes through this action and takes neither outcome.
    const theme = prompt.match(/as "([^"]+)" in the idea skill says/)?.[1];
    expect(theme).toBe("Theme decompose");
    for (const tree of trees) expect(read(skill(tree, "idea")), tree.name).toContain(`\n#### ${theme} (`);
    // The ending for a theme names the same section, and the proposal only for an idea that is no theme.
    expect(ending).toContain(`as "${theme}" in the idea skill says`);
    expect(prompt).toContain(ending);
    const port = slice(
      "packages/chorus-hermes/chorus/chorus_hermes/prompts.py",
      { start: 'if action == "elaboration_answered":', end: 'if action == "elaboration_verified":' },
      "elaboration_answered wake",
    );
    // Join the port's adjacent string literals and resolve their `\n` escapes.
    const text = port.replace(/["']\n\s*f?["']/g, "").replaceAll("\\n", "\n");
    expect(outcomes(text, "Hermes port")).toBe(outcomes(prompt, "cli/prompts.mjs"));
  });

  it("says in the Theme decompose section when to resolve, and whose answers make a request unnecessary", () => {
    // The wake sends a theme's answered child round to this section, so the section carries the wake's rules:
    // when to resolve, that a person's answers are the confirmation, and the field that shows who answered.
    const added =
      "; (4) then resolve the theme's elaboration with `chorus_pm_validate_elaboration`, if it is not resolved yet and no further child round is needed. " +
      "The answers to the child round are the confirmation for that resolve, so raise no approval request for it. " +
      "This is an exception to the approval request of Step 5, item 5. " +
      "Only answers that a person gave confirm the child round: in `chorus_get_elaboration`, the answer's `answeredBy.type` is `user`. " +
      "Where it is `agent`, the answer confirms nothing, even when the agent submitted what a person said in the session: " +
      "ask the person with the approval request of Step 5, item 5, " +
      "and create that child, or resolve, only after they confirm.\n";
    for (const tree of trees) {
      const text = slice(skill(tree, "idea"), { start: "#### Theme decompose (", end: "\n---\n" }, "Theme decompose section");
      expect(text, tree.name).toContain(added);
    }
  });

  it("names the theme exception in the Tips line that asks for the request before every resolve", () => {
    // Eight trees say "Always"; the standalone tree only suggests the request, so it needs no exception.
    const line =
      "- Always confirm your understanding with an approval request before resolving. " +
      'An exception: a theme\'s child round that a person answered (see "Theme decompose")';
    const tips = (tree: (typeof trees)[number]) =>
      read(skill(tree, "idea")).split("\n").filter((candidate) => candidate.startsWith("- Always confirm your understanding"));
    const absolute = trees.filter((tree) => tips(tree).length > 0);
    expect(absolute.map((tree) => tree.name).sort()).toEqual(trees.map((tree) => tree.name).filter((name) => name !== "standalone").sort());
    for (const tree of absolute) expect(tips(tree), tree.name).toEqual([line]);
  });

  it("never sends a theme to a proposal from the resolve step or the Next list", () => {
    // A theme gets no proposal, so each line that names the proposal as the step after the resolve names the theme case too.
    const gateway: string[] = [];
    for (const tree of trees) {
      const lines = read(skill(tree, "idea")).split("\n");
      const gate = lines.filter((line) => line.includes("the gating signal that lets a downstream Proposal be submitted"));
      expect(gate, tree.name).toHaveLength(1);
      expect(gate[0], tree.name).toContain(
        'lets a downstream Proposal be submitted. A theme gets no proposal: after its resolve, propose the child ideas it still needs (see "Theme decompose").',
      );
      const next = lines.filter((line) => line.startsWith("- Once elaboration is resolved, "));
      expect(next, tree.name).toHaveLength(1);
      expect(next[0], tree.name).toMatch(
        / to create a Proposal with document and task drafts\. A theme gets no proposal: propose the child ideas it still needs instead \(see "Theme decompose"\)$/,
      );
      // The gateway note of Step 6: an `idea:admin` agent can resolve a theme it is not assigned to, which sends the
      // verified wake. The "Verify Elaborate" line of the Next list is about a button the idea panel disables for a theme.
      for (const line of lines.filter((candidate) => candidate.includes("**Assignee OR idea:admin gateway (N2):**"))) {
        gateway.push(tree.name);
        expect(line, tree.name).toContain(
          'agent to write the proposal (for a theme, to carry on with its child ideas: see "Theme decompose").',
        );
      }
    }
    expect(gateway.sort()).toEqual(["agy", "claude", "codex", "hermes", "kiro", "standalone"]);
    // The tools reference says the same of the gateway resolve and the gateway skip.
    const reference = read("docs/MCP_TOOLS.md");
    expect(reference).toContain(
      'agent to write the proposal (for a theme, to carry on with its child ideas: see "Theme decompose" in the idea skill)',
    );
    expect(reference).toContain("agent to write the proposal, or for a theme to carry on with its child ideas (parity");
    expect(reference).not.toMatch(/agent to write the proposal (—|\(parity)/);
    // Hermes sends every answered wake to item 5; a theme's answered child round takes the decompose flow.
    expect(read(skill(hermes, "idea"))).toContain(
      "continue with item 5. The human answering in the UI submits the answers, so skip item 4 in that case. " +
        'For a theme\'s answered child round, follow "Theme decompose" in place of item 5.',
    );
  });

  it("has the verified and assigned wakes send a theme to its child ideas in the CLI, Hermes and OpenClaw", () => {
    const theme = "A theme is an idea that chorus_get_idea shows with isContainer: true, and it gets no proposal. ";
    const step =
      'follow "Theme decompose" in the idea skill instead: create the accepted child ideas that do not exist yet, ' +
      "and propose the child ideas it still needs. ";
    const wakes = {
      elaboration_verified: `do NOT answer elaboration questions. ${theme}If this is a theme, ${step}For any other idea, proceed to WRITE THE PROPOSAL: `,
      idea_claimed:
        `if it is already elaborated, author the proposal. ${theme}If this is a theme that is already elaborated, ${step}` +
        "Stop at the human proposal/verify gates",
    };
    // CI does not run the plugin's own tests, and pytest is not installed everywhere: read both sources as well.
    const source = (file: string) => readFileSync(path.join(root, file), "utf8");
    const hermesPort = source("packages/chorus-hermes/chorus/chorus_hermes/prompts.py").replace(/["']\n\s*f?["']/g, "");
    const openclaw = source("packages/openclaw-plugin/src/event-router.ts").replace(/` \+\n\s*`/g, "");
    for (const [action, sentence] of Object.entries(wakes)) {
      const prompt = buildPrompt({
        uuid: "n-1", projectUuid: "p-1", entityType: "idea", entityUuid: "i-1", entityTitle: "Alpha", action,
        message: "", actorType: "user", actorUuid: "u-1", actorName: "Olive",
      });
      expect(prompt, action).toContain(sentence);
      expect(hermesPort, `Hermes ${action}`).toContain(sentence);
      expect(openclaw, `OpenClaw ${action}`).toContain(sentence);
    }
  });

  it("gives the decompose entry the confirmation and the resolve of the wake, in the CLI and in the Hermes port", () => {
    const text = composeConversationalIdeaInstruction({ ideaUuid: "i-1", projectUuid: "p-1", descriptionText: "d", mode: "decompose" });
    const steps = text.split("\n").filter((line: string) => /^[3-7]\. /.test(line));
    expect(steps).toHaveLength(5);
    // A scope round the user answers comes back through the answered wake, which asks for the request and the resolve.
    expect(steps[0]).toContain(
      "You may self-answer in headless and continue with step 4. If you ask the user instead, end the turn: " +
      "their answers wake this conversation (the existing elaboration-answered wake), and that wake has you confirm your " +
      "understanding with an approval request and resolve the elaboration before step 4.",
    );
    // The last step is the resolve of "Theme decompose", with the same rule for who has to have answered.
    expect(steps[4]).toBe(
      "7. Then resolve the container's elaboration with chorus_pm_validate_elaboration, if it is not resolved yet and no further " +
      'child round is needed; the resolve moves the container to "elaborated". The user\'s answers to the child round are the ' +
      "confirmation for that resolve, so raise no approval request for it. Only answers that a person gave count: " +
      '"Theme decompose" in the idea skill says how to tell who answered, and what to do when an agent did.',
    );
    expect(text).not.toContain('status stays "elaborated"');
    const port = readFileSync(path.join(root, "packages/chorus-hermes/chorus/chorus_hermes/prompts.py"), "utf8")
      .replaceAll("\\'", "'").replaceAll("{idea_uuid}", "i-1");
    for (const line of steps) expect(port, line.slice(0, 40)).toContain(line);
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
    // The skip example must not read as leave to skip with only a recorded reason: the idea skill asks first.
    expect(text).toContain("when a skill says to ask permission before skipping a step, ask through Chorus as above and do not skip before the answer");
    expect(text).not.toContain("record the reason in a Chorus comment");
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
