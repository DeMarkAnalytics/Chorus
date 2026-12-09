// cli/plan-limit-collector.mjs
// `chorus plan-limits collect [--loop]`: report this box's stored Claude `/login` seat
// (GET /api/oauth/usage) to Chorus as one C1 snapshot (C3). Spends no model tokens.

import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveMcpCredentials } from "./credentials.mjs";
import { seatUsageAdapter } from "./plan-limit-adapters.mjs";

export const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const OAUTH_BETA = "oauth-2025-04-20";
export const LOOP_INTERVAL_MS = 15 * 60 * 1000;
export const LOOP_JITTER_MS = 60 * 1000;
// A 429 with no usable retry-after waits an hour: the observed throttle on this endpoint.
export const DEFAULT_RETRY_AFTER_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const EXIT_OK = 0;
const EXIT_USAGE = 2;

export function planLimitsHelpText(version = "") {
  return `chorus plan-limits${version ? ` (v${version})` : ""}

USAGE
  chorus plan-limits collect [--loop] [--agent <name|uuid>]

  collect          Read the stored Claude /login seat's plan usage and post one
                   seat snapshot to Chorus with this agent's API key. Posts nothing
                   (exit 0) when there is no stored login, the token has expired,
                   or the usage endpoint is throttled or unreachable.
  --loop           Repeat every 15 minutes plus 0-60 s of jitter (supervisord).
  --agent <name>   Which ~/.chorus/daemon.json agent to report as, when it lists several.
  -h, --help       Show this help.
`;
}

/** Parse argv after `plan-limits`. @returns {{help:true}|{error:string}|{action:"collect",loop:boolean,agent?:string}} */
export function parsePlanLimitsArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.length === 0) return { error: "missing action (expected: collect)" };
  const [action, ...rest] = argv;
  if (action !== "collect") return { error: `unknown action "${action}" (expected: collect)` };
  const parsed = { action, loop: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--loop") parsed.loop = true;
    else if (arg === "--agent" && rest[i + 1] && !rest[i + 1].startsWith("-")) parsed.agent = rest[++i];
    else if (arg.startsWith("--agent=") && arg.length > 8) parsed.agent = arg.slice(8);
    else return { error: `unknown or incomplete argument "${arg}"` };
  }
  return parsed;
}

/** Claude Code keeps `.credentials.json` in CLAUDE_CONFIG_DIR, else ~/.claude. */
export function claudeCredentialsPath(env, home) {
  const dir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  return join(dir, ".credentials.json");
}

export function stateFilePath(home) {
  return join(home, ".chorus", "plan-limits-state.json");
}

/**
 * `retry-after` (delta seconds or HTTP date) -> the Date before which no call may be made.
 * @returns {Date|null} null when absent or unparseable.
 */
export function parseRetryAfter(value, now) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return new Date(now.getTime() + Number(text) * 1000);
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : new Date(at);
}

function defaultDeps() {
  return {
    env: process.env,
    home: homedir(),
    fs: {
      readFile: (p) => readFile(p, "utf8"),
      writeFile: (p, data, opts) => writeFile(p, data, opts),
      mkdir: (p, opts) => mkdir(p, opts),
      chmod: (p, mode) => chmod(p, mode),
    },
    fetch: globalThis.fetch,
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`),
    resolveCreds: resolveMcpCredentials,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    random: Math.random,
  };
}

async function readState(deps, path) {
  try {
    const state = JSON.parse(await deps.fs.readFile(path));
    const notBefore = new Date(state?.notBefore);
    return Number.isNaN(notBefore.getTime()) ? null : notBefore;
  } catch {
    return null;
  }
}

async function writeState(deps, path, notBefore) {
  await deps.fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await deps.fs.writeFile(path, `${JSON.stringify({ notBefore: notBefore.toISOString() })}\n`, { mode: 0o600 });
  await deps.fs.chmod(path, 0o600);
}

/** Read the stored login's access token. @returns {{token:string}|{skip:string}} */
async function readSeatToken(deps) {
  const path = claudeCredentialsPath(deps.env, deps.home);
  let raw;
  try {
    raw = await deps.fs.readFile(path);
  } catch (err) {
    return { skip: err?.code === "ENOENT" ? `no stored Claude login (${path} not found)` : `cannot read ${path} (${err?.code ?? "error"})` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { skip: `cannot parse ${path}` };
  }
  const token = parsed?.claudeAiOauth?.accessToken;
  if (typeof token !== "string" || token.trim() === "") return { skip: `no stored Claude login (no claudeAiOauth in ${path})` };
  return { token: token.trim() };
}

/**
 * One collection. Never throws and never posts on any failure; each run logs exactly one line.
 * @returns {Promise<{outcome:string}>}
 */
export async function collectOnce(opts = {}, injected = {}) {
  const deps = { ...defaultDeps(), ...injected };
  const secrets = [];
  const say = (message) => {
    let line = `[plan-limits] ${deps.now().toISOString()} ${message}`;
    for (const s of secrets) if (s) line = line.split(s).join("[redacted]");
    deps.log(line);
  };
  try {
    return await collect(opts, deps, secrets, say);
  } catch (err) {
    say(`unexpected error: ${err?.name ?? "Error"}: ${err?.message ?? err}`);
    return { outcome: "error" };
  }
}

async function collect(opts, deps, secrets, say) {
  const statePath = stateFilePath(deps.home);
  const notBefore = await readState(deps, statePath);
  if (notBefore && notBefore > deps.now()) {
    say(`skipped: usage endpoint throttled until ${notBefore.toISOString()}`);
    return { outcome: "deferred" };
  }

  const seat = await readSeatToken(deps);
  if (seat.skip) {
    say(`skipped: ${seat.skip}`);
    return { outcome: "no-login" };
  }
  secrets.push(seat.token);

  let creds;
  try {
    creds = deps.resolveCreds({ agent: opts.agent }, {});
  } catch (err) {
    say(`skipped: cannot resolve Chorus credentials: ${String(err?.message ?? err).split("\n")[0]}`);
    return { outcome: "no-chorus-creds" };
  }
  secrets.push(creds.apiKey);

  let res;
  try {
    res = await deps.fetch(USAGE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${seat.token}`, "anthropic-beta": OAUTH_BETA },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    say(`usage request failed: ${err?.name ?? "Error"}: ${err?.message ?? err}`);
    return { outcome: "network-error" };
  }

  if (res.status === 401) {
    say("skipped: stored Claude login expired (401); not refreshing");
    return { outcome: "expired" };
  }
  if (res.status === 429) {
    const now = deps.now();
    const until = parseRetryAfter(res.headers?.get?.("retry-after") ?? null, now)
      ?? new Date(now.getTime() + DEFAULT_RETRY_AFTER_MS);
    try {
      await writeState(deps, statePath, until);
      say(`throttled (429): next call after ${until.toISOString()}`);
    } catch (err) {
      say(`throttled (429) until ${until.toISOString()}, but state write failed: ${err?.code ?? err?.message ?? err}`);
    }
    return { outcome: "throttled" };
  }
  if (!res.ok) {
    say(`usage request returned HTTP ${res.status}`);
    return { outcome: "http-error" };
  }

  let snapshot = null;
  try {
    snapshot = seatUsageAdapter(JSON.parse(await res.text()), { observedAt: deps.now() });
  } catch {
    snapshot = null;
  }
  if (!snapshot) {
    say("usage response was not a parseable five_hour/seven_day body");
    return { outcome: "unparseable" };
  }

  const target = `${creds.url.replace(/\/+$/, "")}/api/agent-report/plan-limits`;
  let post;
  try {
    post = await deps.fetch(target, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    say(`Chorus report failed: ${err?.name ?? "Error"}: ${err?.message ?? err}`);
    return { outcome: "report-failed" };
  }
  if (!post.ok) {
    say(`Chorus report returned HTTP ${post.status}`);
    return { outcome: "report-failed" };
  }
  const summary = snapshot.windows.map((w) => `${w.window} ${w.usedPercent}%`).join(", ");
  say(`posted seat snapshot (${summary})`);
  return { outcome: "posted" };
}

/** Collect, then sleep 15 min + 0-60 s jitter, forever (or `maxRuns` times, for tests). */
export async function collectLoop(opts = {}, injected = {}) {
  const deps = { ...defaultDeps(), ...injected };
  for (let run = 0; opts.maxRuns === undefined || run < opts.maxRuns; run++) {
    await collectOnce(opts, deps);
    if (opts.maxRuns !== undefined && run + 1 >= opts.maxRuns) break;
    await deps.sleep(LOOP_INTERVAL_MS + Math.floor(deps.random() * (LOOP_JITTER_MS + 1)));
  }
}

/** Entry for `chorus plan-limits …`. @returns {Promise<number>} exit code */
export async function runPlanLimits(argv, opts = {}, injected = {}) {
  const out = opts.stdout ?? process.stdout;
  const err = opts.stderr ?? process.stderr;
  const parsed = parsePlanLimitsArgs(argv);
  if (parsed.help) {
    out.write(planLimitsHelpText(opts.version));
    return EXIT_OK;
  }
  if (parsed.error) {
    err.write(`error: ${parsed.error}\n\n${planLimitsHelpText(opts.version)}`);
    return EXIT_USAGE;
  }
  if (parsed.loop) await collectLoop({ agent: parsed.agent }, injected);
  else await collectOnce({ agent: parsed.agent }, injected);
  return EXIT_OK;
}
