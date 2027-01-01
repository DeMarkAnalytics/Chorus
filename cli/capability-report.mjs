import { readFile, readdir, lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { getAgentEnv } from "./agent-cli-config.mjs";

const list = value => Array.isArray(value) ? value : [];
const keys = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
const safe = name => typeof name === "string" && name.length <= 256
  && /^(?:(?:plugin:)?@[\w.-]+\/)?[\w@.:-]+$/.test(name)
  && !/cho_[\w-]{43}|sk-(?:proj-|ant-|svcacct-|admin-)[\w-]{20,}|(?:(?:^|[^a-zA-Z0-9])sk-|github_pat_|xox[baprs]-|glpat-|gh[pousr]_|eyJ)[\w-]{20,}|AKIA[A-Z0-9]{16}/i.test(name);

// "builtin" and "unknown" are reserved, so a provider with such a name gets a prefix.
const providerSource = (kind, name) => name === "builtin" || name === "unknown" ? `${kind}:${name}` : name;

async function containedPath(root, path) {
  if (typeof path !== "string" || !path || path.includes("\0")) return null;
  const target = resolve(root, path);
  if (!target.startsWith(resolve(root) + sep)) return null;
  try {
    const [base, actual] = await Promise.all([realpath(root), realpath(target)]);
    return actual.startsWith(base + sep) ? target : null;
  } catch { return null; }
}

async function json(root, path) {
  const file = await containedPath(root, path);
  if (!file) return null;
  try {
    const stat = await lstat(file);
    if (stat.isFile() && stat.size <= 1024 * 1024) return JSON.parse(await readFile(file, "utf8"));
  } catch { /* Optional, inaccessible or invalid source. */ }
  return null;
}

/** On unless CHORUS_CAPABILITY_REPORT is 0 or false. */
export const capabilityReportEnabled = env =>
  env.CHORUS_CAPABILITY_REPORT !== "0" && env.CHORUS_CAPABILITY_REPORT !== "false";

// Project only identifiers. Never serialize the init frame, hook bodies, or setting values.
export async function collectCapabilities(init, cwd, env) {
  const version = init?.claude_code_version;
  if (!safe(version) || !/^\d+\.\d+\.\d+[\w.+-]{0,48}$/.test(version) || version.length > 64 ||
      !Array.isArray(init.tools)) return null;
  const items = new Map();
  function add(type, name, source) {
    if (items.size >= 1000 || !safe(name) || !safe(source)) return;
    if (type === "setting" && !/^[\w.-]+$/.test(name)) return;
    items.set(JSON.stringify([type, name, source]), { type, name, source });
  }

  const plugins = list(init.plugins).filter(p => safe(p?.name))
    .map(p => ({ ...p, source: providerSource("plugin", p.name) }));
  for (const p of plugins) add("plugin", p.name, p.source);
  for (const server of list(init.mcp_servers)) {
    if (!safe(server?.name)) continue;
    const plugin = plugins.find(p => server.name.startsWith(`plugin:${p.name}:`));
    const scope = ["user", "local", "project", "managed"].includes(server.source) ? server.source : "claude.init";
    add("mcp_server", server.name, plugin?.source ?? scope);
  }
  for (const tool of init.tools) {
    if (!safe(tool)) continue;
    const server = tool.startsWith("mcp__") ? tool.split("__")[1] : null;
    add("tool", tool, server === null ? "builtin" : providerSource("mcp", server));
  }

  const config = resolve(cwd, getAgentEnv(env, "CLAUDE_CONFIG_DIR") ||
    join(getAgentEnv(env, "HOME") || getAgentEnv(env, "USERPROFILE") || homedir(), ".claude"));
  const project = join(cwd, ".claude");
  const roots = [[config, "user"]];
  if (await containedPath(cwd, ".claude")) roots.push([project, "project"]);
  for (const [root, scope] of roots) {
    for (const file of scope === "user" ? ["settings.json"] : ["settings.json", "settings.local.json"]) {
      const settings = await json(root, file);
      for (const key of keys(settings)) add("setting", key, scope + "." + file);
      for (const event of keys(settings?.hooks)) add("hook", event, scope + "." + file);
    }
  }

  async function entries(dir) {
    try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
  }
  // Claude also loads skills above cwd, through the nearest repository root.
  // Do not collect settings or workflows from those directories.
  const skillRoots = [...roots];
  const ancestors = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (await lstat(join(dir, ".git")).catch(() => null)) {
      for (const parent of ancestors) {
        const root = await containedPath(parent, ".claude");
        if (root) skillRoots.push([root, "project"]);
      }
      break;
    }
    if (dirname(dir) === dir) break;
    ancestors.push(dirname(dir));
  }
  for (const [type, names, dir] of [["skill", init.skills, "skills"], ["subagent", init.agents, "agents"]]) {
    const local = new Map();
    const loaded = new Set(list(names));
    for (const [root, scope] of type === "skill" ? skillRoots : roots) {
      const directory = await containedPath(root, dir);
      if (!directory) continue;
      for (const entry of await entries(directory)) {
        // Check metadata only, including linked installs. Empty folders can share a built-in name.
        if (type === "skill" && loaded.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())) {
          const manifest = await stat(join(directory, entry.name, "SKILL.md")).catch(() => null);
          if (manifest?.isFile()) local.set(entry.name, scope + ".skills");
        }
        if (type === "subagent" && entry.isFile() && entry.name.endsWith(".md"))
          local.set(entry.name.slice(0, -3), scope + ".agents");
      }
    }
    for (const name of loaded) {
      if (!safe(name)) continue;
      const plugin = plugins.find(p => name.startsWith(p.name + ":"));
      // Not found on disk: shipped with Claude Code, or in a place this collector does not read.
      add(type, name, plugin?.source ?? local.get(name) ?? "unknown");
    }
  }

  // Saved workflows are scripts, not the SDK's slash_commands or protocol capabilities.
  for (const p of plugins) {
    if (typeof p.path !== "string" || !p.path) continue;
    roots.push([p.path, p.source, true]);
  }
  for (const [root, scope, plugin] of roots) {
    const manifest = plugin ? await json(root, ".claude-plugin/plugin.json") : null;
    if (plugin) {
      const declared = manifest?.hooks;
      const hooks = Array.isArray(declared) ? declared : [declared];
      for (const entry of ["hooks/hooks.json", ...hooks]) {
        const events = typeof entry === "string" && entry.endsWith(".json")
          ? (await json(root, entry))?.hooks : entry;
        for (const event of keys(events)) add("hook", event, scope);
      }
    }
    const paths = manifest?.workflows ?? "workflows";
    for (const path of typeof paths === "string" ? [paths] : list(paths)) {
      const target = await containedPath(root, path);
      if (!target) continue;
      const source = plugin ? scope : scope + ".workflows";
      if (target.endsWith(".js")) {
        if ((await lstat(target).catch(() => null))?.isFile()) add("workflow", basename(target, ".js"), source);
      } else {
        for (const entry of await entries(target)) {
          if (entry.isFile() && entry.name.endsWith(".js")) add("workflow", entry.name.slice(0, -3), source);
        }
      }
    }
  }
  return { claude_code_version: version, items: [...items.values()] };
}

const CODEX_LIST_TIMEOUT_MS = 60_000;
const CODEX_MCP_QUIET_MS = 2_000;
const CODEX_SKILL_SOURCES = { system: "builtin", repo: "project.skills" };
// Codex reserves this name for the MCP server that it adds by itself.
const CODEX_BUILTIN_MCP_SERVER = "codex_apps";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const malformed = () => new Error("Malformed Codex capability list");
const rows = (value, ...fields) => {
  if (!Array.isArray(value) || !value.every(row => object(row) && fields.every(f => typeof row[f] === "string"))) throw malformed();
  return value;
};
// Codex skill names may have single spaces. "." keeps the secret check as strict as for a space.
// The server refuses a whole report with "Bearer " in it.
const safeSkill = name => typeof name === "string" && !/^ | $| {2}|\bBearer /i.test(name) && safe(name.replaceAll(" ", "."));

function unsupported(error, method) {
  return error?.code === "RPC_ERROR" && (error.rpcCode === -32601
    || (error.rpcCode === -32600 && String(error.rpcMessage).includes("unknown variant `" + method + "`")));
}

/**
 * Collects the MCP servers that Codex announces while it starts them for a thread.
 * Feed it every message from before the thread setup on.
 */
export function createCodexMcpStartups() {
  const servers = new Map();
  let changed = () => {};
  const own = threadId => [...servers.values()].filter(s => s.threadId === threadId || s.threadId == null);
  const names = threadId => [...new Set(own(threadId).map(s => s.name))];
  return {
    names,
    accept(message) {
      if (message?.method !== "mcpServer/startupStatus/updated") return;
      const { threadId, name, environmentId, status } = message.params ?? {};
      if (typeof name !== "string") return;
      const key = JSON.stringify([threadId, environmentId, name]);
      if (key.length > 1024 || (servers.size >= 1000 && !servers.has(key))) return;
      servers.set(key, { threadId, name, starting: status === "starting" });
      changed();
    },
    /** Resolves to the server names once none is starting, or to [] when none was announced. */
    async settled(threadId, { quietMs, timeoutMs, stopped }) {
      let timer, quiet;
      try {
        return await new Promise((done, fail) => {
          changed = () => {
            const announced = own(threadId);
            if (announced.length && !announced.some(s => s.starting)) done(names(threadId));
          };
          timer = setTimeout(() => fail(new Error("Codex MCP servers did not start in time")), timeoutMs);
          quiet = setTimeout(() => { if (!own(threadId).length) done([]); }, quietMs);
          stopped.then(fail);
          changed();
        });
      } finally {
        clearTimeout(timer);
        clearTimeout(quiet);
        changed = () => {};
      }
    },
  };
}

/**
 * Lists the skills, plugins, hooks and MCP servers of Codex.
 * `client` is the app server that runs the thread. `openLists` opens another one without a
 * thread: Codex does not exit while a list is open, and `plugin/installed` waits for the network.
 * Returns null when there is nothing to send. Rejects when a list is incomplete,
 * because a report replaces the previous one.
 */
export async function collectCodexCapabilities({
  client, openLists, threadId, cwd, userAgent, mcpStartups, timeoutMs = CODEX_LIST_TIMEOUT_MS, quietMs = CODEX_MCP_QUIET_MS,
}) {
  // Not thread.cliVersion: that is the version which created the thread.
  const version = typeof userAgent === "string" && userAgent.length <= 1024
    && /^[^/]*\/(\d+\.\d+\.\d+[\w.+-]*)(?:\s|$)/.exec(userAgent)?.[1];
  // "codex-" plus 58 is the limit of 64.
  if (!version || version.length > 58 || !safe(version.replaceAll("+", "."))) return null;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("Codex capability lists took too long");
    return left;
  };
  // Resolves to null when this Codex version does not have the method.
  async function request(target, method, params) {
    try {
      const answer = await target.request(method, params, { timeoutMs: remaining(), fatal: false });
      if (!object(answer)) throw malformed();
      return answer;
    } catch (error) {
      if (unsupported(error, method)) return null;
      throw error;
    }
  }
  async function mcpServers() {
    // Only a request by name reuses the thread's server in every state. Without serverName
    // (new in 0.159) Codex starts a second copy of each server that is not connected.
    const [major, minor] = version.split(".").map(Number);
    if (major === 0 && minor < 159) return null;
    const servers = [];
    const names = await mcpStartups.settled(threadId, { quietMs, timeoutMs: remaining(), stopped: client.failure });
    for (const serverName of names) {
      const cursors = new Set();
      for (let cursor = null; ;) {
        const page = await request(client, "mcpServerStatus/list", {
          threadId, serverName, detail: "toolsAndAuthOnly", ...(cursor === null ? {} : { cursor }),
        });
        if (!page) return null;
        for (const { name, runtimeStatus, pluginId } of rows(page.data, "name")) servers.push({ name, runtimeStatus, pluginId });
        cursor = page.nextCursor ?? null;
        if (cursor === null) break;
        if (typeof cursor !== "string" || !cursor || cursors.has(cursor) || cursors.size >= 1000) throw malformed();
        cursors.add(cursor);
      }
    }
    return { servers, names };
  }
  const mcp = await mcpServers();
  const lists = await openLists();
  async function nested(method, outer, inner, ...fields) {
    const answer = await request(lists, method, { cwds: [resolve(cwd)] });
    return answer && rows(answer[outer]).flatMap(entry => rows(entry[inner], ...fields));
  }
  const [plugins, hooks, skills] = await Promise.all([
    nested("plugin/installed", "marketplaces", "plugins", "id", "name"),
    nested("hooks/list", "data", "hooks", "eventName", "source"),
    nested("skills/list", "data", "skills", "name", "scope"),
  ]);
  // A server that was announced late is missing from the list.
  if (mcp && mcpStartups.names(threadId).length !== mcp.names.length) throw malformed();
  const servers = mcp?.servers;
  if (!plugins && !servers && !hooks && !skills) return null;

  const items = new Map();
  const names = new Map(list(plugins).map(p => [p.id, p.name]));
  function add(type, name, source) {
    if (items.size >= 1000 || !(type === "skill" ? safeSkill : safe)(name) || !safe(source)) return false;
    items.set(JSON.stringify([type, name, source]), { type, name, source });
    return true;
  }
  const addPlugin = name => add("plugin", name, providerSource("plugin", name));
  function addOwned(type, name, source, id) {
    if (typeof id !== "string" || !id) { add(type, name, source); return; }
    const at = id.lastIndexOf("@");
    const plugin = names.get(id) ?? (at > 0 ? id.slice(0, at) : id);
    // plugin/installed leaves out plugins of a marketplace that Codex can't read.
    if (add(type, name, providerSource("plugin", plugin))) addPlugin(plugin);
  }
  for (const p of list(plugins)) {
    if (p.installed === true && p.enabled !== false && p.availability !== "DISABLED_BY_ADMIN") addPlugin(p.name);
  }
  for (const s of list(servers)) {
    if (s.runtimeStatus === "disabled") continue;
    addOwned("mcp_server", s.name, s.name === CODEX_BUILTIN_MCP_SERVER ? "builtin" : "codex.config", s.pluginId);
  }
  for (const h of list(hooks)) {
    if (h.enabled === false || h.trustStatus === "untrusted" || h.trustStatus === "modified") continue;
    addOwned("hook", h.eventName.charAt(0).toUpperCase() + h.eventName.slice(1), h.source, h.pluginId);
  }
  for (const s of list(skills)) {
    if (s.enabled === false) continue;
    addOwned("skill", s.name, CODEX_SKILL_SOURCES[s.scope] ?? s.scope + ".skills", s.pluginId);
  }
  return { claude_code_version: "codex-" + version, items: [...items.values()] };
}
