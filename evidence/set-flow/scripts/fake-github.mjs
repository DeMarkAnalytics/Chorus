// A stand-in for GitHub inside the local test server. Load it before the server: NODE_OPTIONS="--import <this file>".
// Chorus's GitHub provider calls one address, https://api.github.com/graphql. This answers that call from a JSON file and lets
// nothing reach GitHub. The file maps "owner/name#number" to { state: "OPEN" | "CLOSED" | "MERGED", branch, sha, draft? }.
import { appendFileSync, readFileSync } from "node:fs";

const STATE = process.env.FAKE_GITHUB_STATE;
const LOG = process.env.FAKE_GITHUB_LOG;
if (!STATE) throw new Error("FAKE_GITHUB_STATE is not set");
const real = globalThis.fetch;
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function answer({ query, variables }) {
  if (/viewer\s*{\s*login/.test(query)) return { data: { viewer: { login: "chorus-test-reader" } } };
  const state = JSON.parse(readFileSync(STATE, "utf8"));
  const data = {};
  const errors = [];
  const asked = [];
  for (const [key, owner] of Object.entries(variables)) {
    if (!key.startsWith("o")) continue;
    const index = key.slice(1);
    const id = `${owner}/${variables[`n${index}`]}#${variables[`p${index}`]}`;
    const found = state[id];
    asked.push(`${id}=${found?.state ?? "missing"}`);
    if (!found) {
      data[`r${index}`] = null;
      errors.push({ type: "NOT_FOUND", message: "Could not resolve to a PullRequest", path: [`r${index}`, "pullRequest"] });
      continue;
    }
    data[`r${index}`] = { pullRequest: {
      state: found.state, isDraft: Boolean(found.draft), mergedAt: found.state === "MERGED" ? found.mergedAt ?? new Date().toISOString() : null,
      additions: found.additions ?? 12, deletions: found.deletions ?? 3, changedFiles: found.changedFiles ?? 2,
      headRefOid: found.sha ?? "0".repeat(40), headRefName: found.branch, mergeStateStatus: found.state === "OPEN" ? "CLEAN" : "UNKNOWN",
      reviewDecision: null, latestOpinionatedReviews: { nodes: [] },
    } };
  }
  if (LOG) appendFileSync(LOG, `${new Date().toISOString()} read ${asked.join(" ")}\n`);
  return errors.length ? { data, errors } : { data };
}

globalThis.fetch = async function fetch(input, init) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const { hostname } = new URL(url, "http://localhost");
  if (hostname !== "api.github.com" && hostname !== "github.com") return real(input, init);
  if (url !== "https://api.github.com/graphql") throw new Error("The test server reaches no GitHub address but the GraphQL API");
  return json(answer(JSON.parse(init.body)));
};
