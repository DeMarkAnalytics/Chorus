// Renders the prompt-parity fixtures through cli/prompts.mjs (the source of truth).
// Usage: node render_prompts.mjs <repoRoot> <fixtures.json>  -> JSON on stdout.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [repoRoot, fixturesPath] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(join(repoRoot, "cli", file)).href);
const prompts = await load("prompts.mjs");
const { codeText } = await load("prompt-text.mjs");
const { parseScopedAnchor } = await load("session-anchor.mjs");
const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8"));

function render(fn) {
  try {
    return { ok: fn() };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

const out = {
  wakeActions: [...prompts.WAKE_ACTIONS].sort(),
  single: fixtures.single.map((f) => ({ name: f.name, ...render(() => prompts.buildPrompt(f.notification)) })),
  batch: fixtures.batch.map((f) => ({ name: f.name, ...render(() => prompts.buildBatchPrompt(f.notifications)) })),
  pushRuleException: prompts.PUSH_RULE_EXCEPTION,
  codeTexts: fixtures.codeTexts.map((value) => codeText(value)),
  reviewSessions: fixtures.sessions.map((value) => parseScopedAnchor(value)?.kind === "review"),
};
process.stdout.write(JSON.stringify(out));
