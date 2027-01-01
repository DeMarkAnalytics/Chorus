import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { collectCodexCapabilities, createCodexMcpStartups } from "../capability-report.mjs";

const THREAD = "thread-1";
const AGENT = "chorus/0.172.0 (Linux; x86_64) unknown (chorus; 1.0.0)";
const SECRET = "PRIVATE";
const rpcError = (method, rpcCode, rpcMessage) =>
  Object.assign(new Error("RPC request failed"), { code: "RPC_ERROR", method, rpcCode, rpcMessage });
const plugin = (name, extra) => ({
  id: `${name}@market`, name, installed: true, enabled: true,
  source: { type: "local", path: `/${SECRET}` }, interface: { shortDescription: SECRET }, ...extra,
});
const skill = (name, extra) => ({
  name, description: SECRET, path: `/${SECRET}/SKILL.md`, scope: "user", enabled: true, pluginId: null, ...extra,
});
const hook = (eventName, extra) => ({
  key: SECRET, eventName, command: `run ${SECRET}`, sourcePath: `/${SECRET}`, source: "user",
  pluginId: null, enabled: true, trustStatus: "trusted", ...extra,
});
const server = (name, extra) => ({
  name, runtimeStatus: "connected", pluginId: null, httpOrigin: `https://${SECRET}.example`,
  tools: { t: { description: SECRET } }, ...extra,
});

/** `answers` maps a method to an error, a result, or a function of the params. */
function setup({ plugins = [], skills = [], hooks = [], servers = [], answers = {}, ...options } = {}) {
  let stop;
  const mcpStartups = createCodexMcpStartups();
  const announce = (name, status, threadId = THREAD) => mcpStartups.accept({
    method: "mcpServer/startupStatus/updated", params: { threadId, name, environmentId: null, status, error: SECRET },
  });
  for (const s of servers) if (s.runtimeStatus !== "disabled") announce(s.name, "starting");
  for (const s of servers) if (s.runtimeStatus !== "disabled") announce(s.name, s.runtimeStatus === "failed" ? "failed" : "ready");
  const defaults = {
    "plugin/installed": { marketplaces: [{ name: "market", path: `/${SECRET}`, plugins }], marketplaceLoadErrors: [] },
    "skills/list": { data: [{ cwd: `/${SECRET}`, skills, errors: [] }] },
    "hooks/list": { data: [{ cwd: `/${SECRET}`, hooks, warnings: [], errors: [] }] },
    "mcpServerStatus/list": ({ serverName }) => ({
      data: servers.filter(s => serverName === undefined || s.name === serverName), nextCursor: null,
    }),
  };
  const answer = async (method, params) => {
    let result = Object.hasOwn(answers, method) ? answers[method] : defaults[method];
    if (typeof result === "function") result = await result(params);
    if (result instanceof Error) throw result;
    return result;
  };
  // The thread's own app server, and the one that only lists.
  const client = { failure: new Promise(done => { stop = done; }), request: vi.fn(answer) };
  const lists = { request: vi.fn(answer) };
  const openLists = vi.fn(async () => lists);
  const collect = extra => collectCodexCapabilities({
    client, openLists, threadId: THREAD, cwd: "/repo", userAgent: AGENT, mcpStartups, quietMs: 1, ...options, ...extra,
  });
  return { client, lists, openLists, collect, announce, stop };
}
const triples = report => report.items.map(i => [i.type, i.name, i.source]);
const everything = {
  plugins: [plugin("demo")], skills: [skill("own")], hooks: [hook("sessionStart")], servers: [server("docs")],
};
const EVERYTHING = [
  ["plugin", "demo", "demo"], ["mcp_server", "docs", "codex.config"],
  ["hook", "SessionStart", "user"], ["skill", "own", "user.skills"],
];

describe("Codex capability report", () => {
  it("reports type, name and source of every type, and nothing else", async () => {
    const { client, lists, openLists, collect } = setup({
      plugins: [plugin("demo"), plugin("builtin")],
      servers: [server("docs"), server("broken", { runtimeStatus: "failed" }), server("unknown", { runtimeStatus: null }),
        server("demo-docs", { pluginId: "demo@market" }), server("codex_apps")],
      hooks: [hook("sessionStart"), hook("preToolUse", { source: "project" }),
        hook("stop", { source: "plugin", pluginId: "demo@market" }), hook("sessionEnd", { source: "mdm", trustStatus: "managed" })],
      skills: [skill("own"), skill("My Spaced Skill"), skill("local", { scope: "repo" }), skill("org", { scope: "admin" }),
        skill("imagegen", { scope: "system" }), skill("demo:ship", { pluginId: "demo@market" }),
        skill("builtin:ship", { pluginId: "builtin@market" })],
    });
    const report = await collect();
    expect(report.claude_code_version).toBe("codex-0.172.0");
    expect(triples(report)).toEqual([
      ["plugin", "demo", "demo"], ["plugin", "builtin", "plugin:builtin"],
      ["mcp_server", "docs", "codex.config"], ["mcp_server", "broken", "codex.config"],
      ["mcp_server", "unknown", "codex.config"], ["mcp_server", "demo-docs", "demo"], ["mcp_server", "codex_apps", "builtin"],
      ["hook", "SessionStart", "user"], ["hook", "PreToolUse", "project"], ["hook", "Stop", "demo"], ["hook", "SessionEnd", "mdm"],
      ["skill", "own", "user.skills"], ["skill", "My Spaced Skill", "user.skills"], ["skill", "local", "project.skills"],
      ["skill", "org", "admin.skills"], ["skill", "imagegen", "builtin"], ["skill", "demo:ship", "demo"],
      ["skill", "builtin:ship", "plugin:builtin"],
    ]);
    expect(JSON.stringify(report)).not.toContain(SECRET);
    for (const item of report.items) expect(Object.keys(item)).toEqual(["type", "name", "source"]);
    for (const [, , options] of [...client.request.mock.calls, ...lists.request.mock.calls]) {
      expect(options.fatal).toBe(false);
      expect(options.timeoutMs).toBeGreaterThan(0);
      expect(options.timeoutMs).toBeLessThanOrEqual(60_000);
      expect(options).not.toHaveProperty("signal");
    }
    // An open list keeps an app server from exiting, so the thread's own one gets none of the three.
    expect(new Set(client.request.mock.calls.map(([method]) => method))).toEqual(new Set(["mcpServerStatus/list"]));
    expect(openLists).toHaveBeenCalledTimes(1);
    expect(lists.request.mock.calls.map(([method, params]) => [method, params])).toEqual(
      ["plugin/installed", "hooks/list", "skills/list"].map(method => [method, { cwds: [resolve("/repo")] }]));
  });

  it("leaves out what is turned off, not installed or not trusted", async () => {
    const { collect } = setup({
      plugins: [plugin("off", { enabled: false }), plugin("suggested", { installed: false }),
        plugin("blocked", { availability: "DISABLED_BY_ADMIN" })],
      servers: [server("off", { runtimeStatus: "disabled" }), server("late", { runtimeStatus: "connected" })],
      hooks: [hook("stop", { enabled: false }), hook("stop", { trustStatus: "untrusted" }), hook("stop", { trustStatus: "modified" })],
      skills: [skill("off", { enabled: false }), skill("off-plugin", { enabled: false, pluginId: "gone@market" })],
      // The server was turned off after it was announced.
      answers: { "mcpServerStatus/list": { data: [server("late", { runtimeStatus: "disabled" })] } },
    });
    expect((await collect()).items).toEqual([]);
  });

  it("leaves out unsafe names and sources, and keeps the rest", async () => {
    const token = "sk-" + "a".repeat(24);
    const { collect } = setup({
      plugins: [plugin(token), plugin("a b"), plugin("ok")],
      hooks: [hook("stop", { source: "https://x.example?a=b" }), hook("")],
      skills: [skill("ok"), skill("my sk-learn helper for big data sets"), skill(token), skill(`use ${token}`),
        skill("Bearer token helper"), skill(" lead"), skill("trail "), skill("two  spaces"), skill("a=b"), skill("https://x.example/a"),
        skill("tab\tname"), skill("x".repeat(257)), skill("theirs", { pluginId: `${token}@market` })],
    });
    expect(triples(await collect())).toEqual([
      ["plugin", "ok", "ok"], ["skill", "ok", "user.skills"], ["skill", "my sk-learn helper for big data sets", "user.skills"],
    ]);
  });

  it.each(["builtin", "unknown"])("keeps a plugin that is named %s apart from the reserved source", async name => {
    const { collect } = setup({ plugins: [plugin(name)], skills: [skill(`${name}:ship`, { pluginId: `${name}@market` })] });
    expect(triples(await collect())).toEqual([["plugin", name, `plugin:${name}`], ["skill", `${name}:ship`, `plugin:${name}`]]);
  });

  it("adds a plugin once through its items when its marketplace can't be read", async () => {
    const { collect } = setup({
      skills: [skill("demo:a", { pluginId: "demo@market" }), skill("demo:b", { pluginId: "demo@market" }),
        skill("team:a", { pluginId: "@team/demo@market" })],
      answers: { "plugin/installed": { marketplaces: [], marketplaceLoadErrors: [{ marketplacePath: SECRET, message: SECRET }] } },
    });
    const report = await collect();
    expect(triples(report)).toEqual([
      ["skill", "demo:a", "demo"], ["plugin", "demo", "demo"], ["skill", "demo:b", "demo"],
      ["skill", "team:a", "@team/demo"], ["plugin", "@team/demo", "@team/demo"],
    ]);
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });

  it("sends what Codex loaded when a list also names broken items", async () => {
    const { collect } = setup({ ...everything, answers: {
      "skills/list": { data: [{ skills: [skill("own")], errors: [{ path: SECRET, message: SECRET }] }] },
      "hooks/list": { data: [{ hooks: [hook("sessionStart")], warnings: [SECRET], errors: [{ path: SECRET, message: SECRET }] }] },
    } });
    expect(triples(await collect())).toEqual(EVERYTHING);
  });

  it("stops at the endpoint limit", async () => {
    const { collect } = setup({ skills: Array.from({ length: 1001 }, (_, i) => skill("skill" + i)) });
    expect((await collect()).items).toHaveLength(1000);
  });
});

describe("Codex version", () => {
  it.each([
    [AGENT, "codex-0.172.0"], ["Codex Desktop/1.2.3-alpha.4 (Mac)", "codex-1.2.3-alpha.4"], ["codex_cli_rs/0.160.1", "codex-0.160.1"],
  ])("reads the running version from %s", async (userAgent, version) => {
    expect((await setup(everything).collect({ userAgent })).claude_code_version).toBe(version);
  });

  it.each([undefined, null, 5, "", "test", "chorus/", "chorus/dev (x)", "chorus/1.2", `chorus/1.2.3${"4".repeat(60)}`, "chorus/1.2.3;x",
    `chorus/1.2.3-sk-${"a".repeat(24)}`, `chorus/1.2.${"3".repeat(2_000_000)};`])(
    "sends nothing and lists nothing for %.40j", async userAgent => {
      const { client, openLists, collect } = setup(everything);
      expect(await collect({ userAgent })).toBeNull();
      expect(client.request).not.toHaveBeenCalled();
      expect(openLists).not.toHaveBeenCalled();
    });
});

describe("Codex list errors", () => {
  const METHODS = [["plugin/installed", "plugin"], ["mcpServerStatus/list", "mcp_server"], ["hooks/list", "hook"], ["skills/list", "skill"]];
  const missing = {
    "-32601": method => rpcError(method, -32601, "Method not found"),
    "-32600": method => rpcError(method, -32600, `Invalid request: unknown variant \`${method}\`, expected one of \`initialize\``),
  };

  describe.each(METHODS)("%s", (method, type) => {
    it.each(["-32601", "-32600"])("is left out when Codex doesn't have it (%s)", async code => {
      const { collect } = setup({ ...everything, answers: { [method]: missing[code](method) } });
      expect(triples(await collect())).toEqual(EVERYTHING.filter(item => item[0] !== type));
    });

    it.each([
      ["another RPC error", rpcError(method, -32603, "internal")],
      ["an unknown variant of a parameter", rpcError(method, -32600, `Invalid request: unknown variant \`x\`, expected \`${method}\``)],
      ["a timeout", Object.assign(new Error(), { code: "RESPONSE_TIMEOUT" })],
      ["a closed connection", Object.assign(new Error(), { code: "CLOSED" })],
      ["null", null], ["a list instead of an object", []], ["an answer without the list", {}],
      ["a row of the wrong shape", method === "mcpServerStatus/list" ? { data: [{ name: 1 }] }
        : method === "plugin/installed" ? { marketplaces: [{ plugins: [{ name: "x" }] }] }
          : { data: [{ skills: [{ name: "x" }], hooks: [null] }] }],
    ])("fails the whole report on %s", async (_, answer) => {
      await expect(setup({ ...everything, answers: { [method]: answer } }).collect()).rejects.toThrow();
    });
  });

  it("sends nothing when Codex has none of the methods", async () => {
    const answers = Object.fromEntries(METHODS.map(([method]) => [method, missing["-32600"](method)]));
    expect(await setup({ ...everything, answers }).collect()).toBeNull();
  });

  it("names a plugin through pluginId when plugin/installed is not supported", async () => {
    const { collect } = setup({
      servers: [server("docs", { pluginId: "one@market" })], hooks: [hook("stop", { pluginId: "two@market" })],
      skills: [skill("ship", { pluginId: "three@market" })],
      answers: { "plugin/installed": missing["-32601"]("plugin/installed") },
    });
    expect(triples(await collect())).toEqual([
      ["mcp_server", "docs", "one"], ["plugin", "one", "one"], ["hook", "Stop", "two"], ["plugin", "two", "two"],
      ["skill", "ship", "three"], ["plugin", "three", "three"],
    ]);
  });
});

describe("Codex MCP servers", () => {
  const mcpCalls = client => client.request.mock.calls.filter(([method]) => method === "mcpServerStatus/list").map(([, params]) => params);
  const base = { threadId: THREAD, detail: "toolsAndAuthOnly" };

  it("asks for each announced server by name, so Codex starts no second copy", async () => {
    const { client, collect } = setup({ servers: [server("one"), server("two", { runtimeStatus: "failed" })] });
    await collect();
    expect(mcpCalls(client)).toEqual([{ ...base, serverName: "one" }, { ...base, serverName: "two" }]);
  });

  it("asks nothing before every server has finished starting", async () => {
    const { client, collect, announce } = setup({ servers: [server("fast"), server("slow")] });
    announce("slow", "starting");
    const running = collect();
    await new Promise(done => setTimeout(done, 20));
    expect(mcpCalls(client)).toEqual([]);
    announce("other-thread", "starting", "thread-2");
    announce("slow", "ready");
    expect(triples(await running)).toEqual([["mcp_server", "fast", "codex.config"], ["mcp_server", "slow", "codex.config"]]);
    expect(mcpCalls(client).map(p => p.serverName)).toEqual(["fast", "slow"]);
  });

  it("asks nothing when Codex announced no server, and never without a name", async () => {
    const { client, collect } = setup({ ...everything, servers: [server("off", { runtimeStatus: "disabled" })] });
    expect(triples(await collect())).toEqual(EVERYTHING.filter(item => item[0] !== "mcp_server"));
    expect(mcpCalls(client)).toEqual([]);
  });

  it("fails when a server is announced after its list was made", async () => {
    let late;
    const { collect, announce } = setup({ answers: { "skills/list": () => { late(); return { data: [] }; } } });
    late = () => announce("late", "starting");
    await expect(collect()).rejects.toThrow();
  });

  it("asks for one server at a time, so many servers can't fill the connection", async () => {
    let open = 0, most = 0;
    const { client, collect } = setup({ servers: Array.from({ length: 1100 }, (_, i) => server("s" + i)), answers: {
      "mcpServerStatus/list": async ({ serverName }) => {
        most = Math.max(most, ++open);
        await null;
        open--;
        return { data: [server(serverName)] };
      },
    } });
    expect((await collect()).items).toHaveLength(1000);
    expect(most).toBe(1);
    expect(mcpCalls(client)).toHaveLength(1000);
  });

  it("reads all pages, and fails when one is missing or the cursor repeats", async () => {
    const pages = { undefined: { data: [server("a")], nextCursor: "1" }, 1: { data: [server("b")], nextCursor: "2" }, 2: { data: [server("c")], nextCursor: null } };
    const paged = overrides => setup({ servers: [server("a")], answers: { "mcpServerStatus/list": ({ cursor }) => ({ ...pages, ...overrides })[cursor] } });
    const { client, collect } = paged();
    expect(triples(await collect()).map(i => i[1])).toEqual(["a", "b", "c"]);
    const first = { ...base, serverName: "a" };
    expect(mcpCalls(client)).toEqual([first, { ...first, cursor: "1" }, { ...first, cursor: "2" }]);
    for (const last of [rpcError("mcpServerStatus/list", -32603, "x"), { data: [], nextCursor: "1" }, { data: [], nextCursor: 3 }, { data: [], nextCursor: "" }]) {
      await expect(paged({ 2: last }).collect()).rejects.toThrow();
    }
  });

  it.each(["0.157.1", "0.158.0"])("leaves them out for Codex %s, which can't list them without a second copy", async version => {
    const { client, collect } = setup(everything);
    const report = await collect({ userAgent: `chorus/${version} (x)` });
    expect(triples(report)).toEqual(EVERYTHING.filter(item => item[0] !== "mcp_server"));
    expect(mcpCalls(client)).toEqual([]);
  });

  it.each(["0.159.0", "1.0.0"])("lists them for Codex %s", async version => {
    expect(triples(await setup(everything).collect({ userAgent: `chorus/${version} (x)` }))).toEqual(EVERYTHING);
  });

  it("stops paging at the deadline", async () => {
    let page = 0;
    const { client, collect } = setup({ servers: [server("a")], timeoutMs: 15, answers: {
      "mcpServerStatus/list": async () => { await new Promise(done => setTimeout(done, 2)); return { data: [], nextCursor: String(++page) }; },
    } });
    await expect(collect()).rejects.toThrow("too long");
    expect(mcpCalls(client).length).toBeLessThan(15);
  });

  it("fails when a server never finishes starting, or the connection closes first", async () => {
    const late = setup({ ...everything, timeoutMs: 10 });
    late.announce("docs", "starting");
    await expect(late.collect()).rejects.toThrow("in time");
    const closed = setup(everything);
    closed.announce("docs", "starting");
    const running = closed.collect();
    closed.stop(new Error("CLOSED"));
    await expect(running).rejects.toThrow("CLOSED");
    expect(mcpCalls(closed.client)).toEqual([]);
  });

  it("does not keep an overlong server name", async () => {
    const { client, collect, announce } = setup(everything);
    announce("x".repeat(2000), "starting");
    expect(triples(await collect())).toEqual(EVERYTHING);
    expect(mcpCalls(client)).toHaveLength(1);
  });

  it("ignores other and malformed messages", () => {
    const startups = createCodexMcpStartups();
    for (const message of [null, {}, { method: "turn/started", params: {} }, { method: "mcpServer/startupStatus/updated" },
      { method: "mcpServer/startupStatus/updated", params: { threadId: THREAD, name: 5 } }]) startups.accept(message);
    return expect(startups.settled(THREAD, { quietMs: 1, timeoutMs: 50, stopped: new Promise(() => {}) })).resolves.toEqual([]);
  });
});
