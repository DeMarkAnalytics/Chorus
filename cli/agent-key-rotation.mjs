import { chmodSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { ChorusClient } from "./chorus-client.mjs";
import { CODEX_FAMILY } from "./codex-family.mjs";
import { loginFilePath, nonEmpty } from "./credentials.mjs";
import { acquireCredentialFileLock } from "./credential-file-lock.mjs";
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
    if (!["ENOENT", "EISDIR", "ENOTDIR", "ELOOP"].includes(error.code)) throw error;
    return null;
  }
}

function daemonUpdate(raw, { apiKey, url, profile }) {
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;

  const entries = Array.isArray(config.agents) ? config.agents.filter((entry) => entry && typeof entry === "object") : [];
  const selected = profile
    ? entries.filter((entry) => [entry.agentUuid, entry.agentName, entry.name, entry.label]
      .some((value) => nonEmpty(value) === profile))
    : entries;
  if (profile && selected.length > 1) throw new Error("Ambiguous agent profile");

  const defaultKey = nonEmpty(config.apiKey);
  const defaultUrl = nonEmpty(config.url);
  const matchesDefault = defaultKey === apiKey;
  const endpoint = (entry, fallback) => mcpEndpoint(nonEmpty(entry.url) ?? defaultUrl ?? fallback);
  const selectedKey = selected.some((entry) =>
    (nonEmpty(entry.apiKey) ?? defaultKey) === apiKey && endpoint(entry, url) === url,
  );
  const matchesFlat = matchesDefault && endpoint(config, url) === url &&
    (entries.length === 0 || (!profile && Boolean(defaultUrl)));
  if (!selectedKey && !matchesFlat) return null;

  // Both the flat resolver and the configured profiles can consume the same stored key.
  const explicit = entries.filter((entry) => nonEmpty(entry.apiKey) === apiKey);
  const inherited = matchesDefault ? entries.filter((entry) => !nonEmpty(entry.apiKey)) : [];
  const consumers = [...explicit, ...inherited];
  const fallback = consumers.length === 1 ? url : undefined;
  if ((matchesDefault && defaultUrl && mcpEndpoint(defaultUrl) !== url) ||
      consumers.some((entry) => endpoint(entry, fallback) !== url)) {
    throw new Error("Shared key has a consumer on another or unspecified server");
  }
  const targets = matchesDefault ? [config, ...explicit] : explicit;
  return (replacement) => {
    for (const target of targets) target.apiKey = replacement;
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
    return { path: realpathSync(daemonPath), requestedPath: daemonPath, update: daemonUpdate };
  }
  const paths = explicitPath ? [explicitPath] : [
    resolveCodexEnvPath(env),
    resolveCodexEnvPath(env, CODEX_FAMILY.trae),
  ];
  const targets = new Map(paths.filter((path) => matches(path, dotenvUpdate)).map((path) => [realpathSync(path), path]));
  if (targets.size !== 1) return null;
  const [[path, requestedPath]] = targets;
  return { path, requestedPath, update: dotenvUpdate };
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
  let lock;
  try {
    target = findTarget(argv[1], credentials, env, opts.loginPath ?? loginFilePath());
    if (!target || /[\r\n]/.test(target.path) || target.path.includes(apiKey)) {
      throw new Error("No unique credential file");
    }
    lock = acquireCredentialFileLock(target.requestedPath);
    if (lock.path !== target.path) throw new Error("Credential path changed before rotation");
  } catch (error) {
    lock?.release();
    err.write(error.code === "CHORUS_CREDENTIAL_LOCKED"
      ? "error: Credential file is locked by an active or interrupted update.\n"
      : "error: Could not select a writable credential file matching the current key and server. Check the daemon profile or use --env-file.\n");
    return 2;
  }

  let client;
  try {
    if (!target.update(readFileSync(lock.path, "utf8"), credentials)) {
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
    const update = target.update(readFileSync(lock.path, "utf8"), credentials);
    if (!update) throw new Error("Credential changed during rotation");
    const staged = join(lock.directory, "replacement");
    writeFileSync(staged, update(replacement), { flag: "wx", mode: 0o600, flush: true });
    chmodSync(staged, 0o600);
    renameSync(staged, lock.path);
    out.write(`${lock.path}\n${expiresOldKeyAt}\n`);
    return 0;
  } catch {
    // Tool, transport, parser and filesystem errors may contain credentials.
    err.write("error: Key rotation did not complete locally. The credential file was not updated. If the server rotated the key, contact a Chorus administrator before the grace window ends.\n");
    return 1;
  } finally {
    lock.release();
    try {
      await client?.disconnect();
    } catch {
      // The key has already been persisted on success.
    }
  }
}
