// Shared setup for the run "sets from the proposal to the second pull request" on a local throwaway server and database.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
export const WT = process.env.WT ?? "/home/dev/worktrees/task-sets";
export const DIR = new URL(".", import.meta.url).pathname.replace(/\/$/, "");
export const WORK = process.env.WORK ?? "/tmp/sets-e2e";
export const BASE = process.env.BASE ?? "http://localhost:8772";
export const DB = readFileSync(`${WORK}/dburl-app`, "utf8").trim();
export const OUT = `${DIR}/out`;
export const STATE_FILE = `${WORK}/github.json`;
const require = createRequire(WT + "/package.json");
export const pg = require("pg");
const pwDir = readdirSync(WT + "/node_modules/.pnpm").find((d) => /^playwright@\d/.test(d));
export const pw = (await import(`${WT}/node_modules/.pnpm/${pwDir}/node_modules/playwright/index.js`)).default;

export async function db() {
  const client = new pg.Client({ connectionString: DB });
  await client.connect();
  return client;
}

// ----- What the run remembers between steps
const RUN = `${WORK}/run.json`;
export const run = existsSync(RUN) ? JSON.parse(readFileSync(RUN, "utf8")) : {};
export const remember = (more) => { Object.assign(run, more); writeFileSync(RUN, JSON.stringify(run, null, 2)); };

// ----- The transcript: what each step did and what the server said, for the evidence page
const LOG = `${OUT}/transcript.md`;
export const note = (text) => { console.log(text); appendFileSync(LOG, text + "\n\n"); };
export const heading = (text) => note(`\n## ${text}\n`);
export const block = (label, value) => note(`**${label}**\n\n\`\`\`\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n\`\`\`\n`);

// ----- An agent's MCP calls, over HTTP with its API key, as an installed plugin makes them
export async function mcp(key, tool, args) {
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${key}` };
  const res = await fetch(`${BASE}/api/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${tool}: HTTP ${res.status} ${text.slice(0, 300)}`);
  const body = (res.headers.get("content-type") ?? "").includes("event-stream")
    ? JSON.parse(text.split("\n").filter((line) => line.startsWith("data:")).pop().slice(5))
    : JSON.parse(text);
  if (body.error) throw new Error(`${tool}: ${JSON.stringify(body.error).slice(0, 400)}`);
  const said = (body.result.content ?? []).map((part) => part.text ?? "").join("\n");
  return { isError: Boolean(body.result.isError), text: said };
}
/** A call that has to succeed. Returns the JSON the tool gave, without a note after it. */
export async function ok(key, tool, args) {
  const { isError, text } = await mcp(key, tool, args);
  if (isError) throw new Error(`${tool} was refused: ${text.slice(0, 600)}`);
  const end = text.lastIndexOf("}");
  return JSON.parse(text.slice(0, end + 1));
}
/** A call that has to be refused. Returns the refusal as the agent gets it. */
export async function refused(key, tool, args) {
  const { isError, text } = await mcp(key, tool, args);
  if (!isError) throw new Error(`${tool} should have been refused, but said: ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return text; }
}

// ----- The person's own requests, with the session of the logged-in browser
export async function asPerson(path, { method = "GET", body } = {}) {
  const { cookies } = JSON.parse(readFileSync(`${WORK}/state.json`, "utf8"));
  const res = await fetch(BASE + path, {
    method, headers: { Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "), Origin: BASE, ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.success === false) throw new Error(`${method} ${path}: HTTP ${res.status} ${JSON.stringify(json).slice(0, 400)}`);
  return json?.data ?? json;
}

// ----- The fake Git host: what it says about each pull request
export const hostState = () => (existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {});
export function setHost(repo, number, change) {
  const state = hostState();
  state[`${repo}#${number}`] = { ...state[`${repo}#${number}`], ...change };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ----- The two test repositories: a bare one that stands for the host, and the agent's clone
const gitEnv = {
  PATH: process.env.PATH, HOME: `${WORK}/git`, GIT_CONFIG_GLOBAL: `${WORK}/git/gitconfig`, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Homer", GIT_AUTHOR_EMAIL: "homer@example.invalid", GIT_COMMITTER_NAME: "Homer", GIT_COMMITTER_EMAIL: "homer@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-29T12:00:00Z", GIT_COMMITTER_DATE: "2026-12-29T12:00:00Z", LC_ALL: "C",
};
export const bare = (repo) => `${WORK}/git/host/${repo}.git`;
export const clone = (repo) => `${WORK}/git/homer/${repo}`;
export const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export { gitEnv };

export async function until(label, fn, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > end) throw new Error("timed out: " + label);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}
