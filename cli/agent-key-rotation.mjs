import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { ChorusClient } from "./chorus-client.mjs";
import { CODEX_FAMILY } from "./codex-family.mjs";
import { loginFilePath, nonEmpty } from "./credentials.mjs";
import { resolveCodexEnvPath } from "./init/steps/credential-seed.mjs";

const HELP = `USAGE
  chorus agents rotate-key [--env-file <path>]

Use CHORUS_URL and the current CHORUS_API_KEY. Update the matching daemon
configuration or Codex-family .env file, or select a dotenv file with --env-file.
Print the updated path and old-key expiration time on separate lines.
Restart the daemon and any running clients using this key before it expires.
`;

function mcpEndpoint(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      return new URL("/api/mcp", url).href;
    }
  } catch {
    // Invalid configuration. Never include its value in an error.
  }
  return null;
}

function readIfPresent(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function daemonUpdate(raw, { apiKey, url, profile }) {
  const config = JSON.parse(raw);
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Invalid daemon configuration");
  }
  const entries = Array.isArray(config.agents) ? config.agents.filter((entry) => entry && typeof entry === "object") : [];
  const selected = profile
    ? entries.filter((entry) => [entry.agentUuid, entry.agentName, entry.name, entry.label]
      .some((value) => nonEmpty(value) === profile))
    : entries;
  if (profile && selected.length > 1) throw new Error("Ambiguous agent profile");

  const defaultUrl = nonEmpty(config.url);
  const entryEndpoint = (entry) => mcpEndpoint(nonEmpty(entry.url) ?? defaultUrl ?? url);
  const matches = selected.filter((entry) =>
    nonEmpty(entry.apiKey) === apiKey && entryEndpoint(entry) === url,
  );
  if (matches.length > 1) throw new Error("Ambiguous agent key");

  let target = matches[0];
  if (!target && nonEmpty(config.apiKey) === apiKey && mcpEndpoint(defaultUrl ?? url) === url &&
      (entries.length === 0 || selected.some((entry) => !nonEmpty(entry.apiKey) && entryEndpoint(entry) === url))) {
    // Other profiles inherit the key even when they override the server URL.
    const inherited = entries.filter((entry) => !nonEmpty(entry.apiKey));
    if (inherited.some((entry) =>
      mcpEndpoint(nonEmpty(entry.url) ?? defaultUrl ?? (inherited.length === 1 ? url : undefined)) !== url,
    )) {
      throw new Error("Shared key has a consumer on another or unspecified server");
    }
    target = config;
  }
  if (!target) return null;
  const duplicateEntry = entries.some((entry) => entry !== target && nonEmpty(entry.apiKey) === apiKey);
  const duplicateDefault = target !== config && nonEmpty(config.apiKey) === apiKey;
  if (duplicateEntry || duplicateDefault) throw new Error("Key is stored in multiple daemon entries");
  return (replacement) => {
    target.apiKey = replacement;
    return JSON.stringify(config, null, 2) + "\n";
  };
}

function dotenvUpdate(raw, { apiKey, url }) {
  const parsed = parseEnv(raw);
  if (parsed.CHORUS_API_KEY !== apiKey || (parsed.CHORUS_URL && mcpEndpoint(parsed.CHORUS_URL) !== url)) {
    return null;
  }

  // Replace the value in place so comments, quoting, CRLF and unrelated settings survive.
  // Decline duplicate assignments and constructs we cannot safely rewrite.
  const assignments = [...raw.matchAll(/^[ \t]*(?:export[ \t]+)?CHORUS_API_KEY[ \t]*=/gm)];
  const matches = [...raw.matchAll(/^([ \t]*(?:export[ \t]+)?CHORUS_API_KEY[ \t]*=[ \t]*)(["']?)(cho_[A-Za-z0-9_-]+)\2(?=[ \t]*(?:#[^\r\n]*)?\r?$)/gm)];
  if (assignments.length !== 1 || matches.length !== 1 || matches[0][3] !== apiKey) return null;
  const [match] = matches;
  const start = match.index + match[1].length + match[2].length;
  return (replacement) => raw.slice(0, start) + replacement + raw.slice(start + apiKey.length);
}

function findTarget(explicitPath, credentials, env, daemonPath) {
  const matches = (path, update) => {
    const raw = readIfPresent(path);
    return raw !== null && update(raw, credentials);
  };
  if (!explicitPath && matches(daemonPath, daemonUpdate)) {
    return { path: realpathSync(daemonPath), update: daemonUpdate };
  }
  const paths = explicitPath ? [explicitPath] : [
    resolveCodexEnvPath(env),
    resolveCodexEnvPath(env, CODEX_FAMILY.trae),
  ];
  const targets = new Set(paths.filter((path) => matches(path, dotenvUpdate)).map((path) => realpathSync(path)));
  if (targets.size !== 1) return null;
  return { path: [...targets][0], update: dotenvUpdate };
}

// Keys from the server use the cho_ prefix followed by 32 bytes encoded as base64url.
const ROTATED_KEY = /^cho_[A-Za-z0-9_-]{43}$/;
const CURRENT_KEY = /^cho_[A-Za-z0-9_-]+$/;
const CUTOFF = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export async function rotateAgentKey(argv, opts = {}) {
  const out = opts.stdout ?? process.stdout;
  const err = opts.stderr ?? process.stderr;
  const env = opts.env ?? process.env;
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    out.write(HELP);
    return 0;
  }
  if (argv.length && (argv.length !== 2 || argv[0] !== "--env-file" || !argv[1] || argv[1].startsWith("-"))) {
    err.write(HELP);
    return 2;
  }

  const apiKey = nonEmpty(env.CHORUS_API_KEY);
  const url = mcpEndpoint(env.CHORUS_URL);
  if (!CURRENT_KEY.test(apiKey ?? "") || !url) {
    err.write("error: Set CHORUS_URL and a valid CHORUS_API_KEY before rotating.\n");
    return 2;
  }

  const credentials = { apiKey, url, profile: nonEmpty(env.CHORUS_AGENT_PROFILE) };
  let target;
  let scratch;
  try {
    target = findTarget(argv[1], credentials, env, opts.loginPath ?? loginFilePath());
    if (!target || /[\r\n]/.test(target.path) || target.path.includes(apiKey)) {
      throw new Error("No unique credential file");
    }
    // An exclusive directory also serializes rotations of different keys in the same file.
    scratch = join(dirname(target.path), `.chorus-rotation-${basename(target.path)}.lock`);
    mkdirSync(scratch, { mode: 0o700 });
  } catch (error) {
    err.write(error.code === "EEXIST"
      ? "error: Credential file is locked by an active or interrupted rotation.\n"
      : "error: Could not select a writable credential file matching the current key and server. Check the daemon profile or use --env-file.\n");
    return 2;
  }

  let client;
  try {
    if (!target.update(readFileSync(target.path, "utf8"), credentials)) {
      throw new Error("Credential changed before rotation");
    }
    client = opts.makeClient ? opts.makeClient({ url, apiKey }) : new ChorusClient({ url, apiKey });
    const result = await client.callTool("chorus_rotate_api_key");
    const { apiKey: replacement, expiresOldKeyAt } = result ?? {};
    if (typeof replacement !== "string" || !ROTATED_KEY.test(replacement) || replacement === apiKey ||
        typeof expiresOldKeyAt !== "string" || !CUTOFF.test(expiresOldKeyAt) || !Number.isFinite(Date.parse(expiresOldKeyAt))) {
      throw new Error("Invalid rotation response");
    }

    // Re-read after the request to preserve edits made while it was in flight.
    const update = target.update(readFileSync(target.path, "utf8"), credentials);
    if (!update) throw new Error("Credential changed during rotation");
    const staged = join(scratch, "replacement");
    writeFileSync(staged, update(replacement), { flag: "wx", mode: 0o600, flush: true });
    chmodSync(staged, 0o600);
    renameSync(staged, target.path);
    out.write(`${target.path}\n${expiresOldKeyAt}\n`);
    return 0;
  } catch {
    // Tool, transport, parser and filesystem errors may contain credentials.
    err.write("error: Key rotation did not complete locally. The credential file was not updated. If the server rotated the key, contact a Chorus administrator before the grace window ends.\n");
    return 1;
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Cleanup failure must not mask the outcome or print a filesystem error.
    }
    try {
      await client?.disconnect();
    } catch {
      // The key has already been persisted on success.
    }
  }
}
