import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rotateAgentKey } from "../agent-key-rotation.mjs";
import { removeAgent } from "../agents.mjs";
import { acquireCredentialFileLock } from "../credential-file-lock.mjs";
import { resolveCredentials } from "../credentials.mjs";
import { resolveInstallCredentials } from "../daemon-install-config.mjs";
import { seedCredentials, upsertDotenvFile } from "../init/steps/credential-seed.mjs";
import { appendAgentConfig, runLogin, updateAgentSettings, updateDaemonConfig } from "../login.mjs";

const oldKey = "cho_" + "a".repeat(43);
const replacement = "cho_" + "b".repeat(43);
const url = "https://example.test";
const expiresOldKeyAt = "2026-12-26T23:00:00.000Z";

describe("chorus agents rotate-key", () => {
  let root, loginPath, stdout, stderr, env, client, makeClient;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chorus-rotate-test-"));
    loginPath = join(root, "daemon.json");
    stdout = { write: vi.fn() };
    stderr = { write: vi.fn() };
    env = { CHORUS_URL: url, CHORUS_API_KEY: oldKey, CODEX_HOME: join(root, "codex"), TRAE_HOME: join(root, "trae") };
    client = {
      callTool: vi.fn().mockResolvedValue({ apiKey: replacement, expiresOldKeyAt }),
      disconnect: vi.fn(),
    };
    makeClient = vi.fn(() => client);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(...args) {
    return rotateAgentKey(args, { stdout, stderr, env, loginPath, makeClient });
  }

  it("updates the selected daemon entry with mode 0600 and prints the path and cutoff", async () => {
    env.CHORUS_AGENT_PROFILE = "current";
    const agents = [
      { agentName: "other", apiKey: "cho_other", url },
      { agentName: "current", apiKey: oldKey, url },
    ];
    writeFileSync(loginPath, JSON.stringify({ agents, browseRoots: ["/workspace"] }));
    expect(await run()).toBe(0);
    expect(makeClient).toHaveBeenCalledWith({ apiKey: oldKey, url: url + "/api/mcp" });
    expect(client.callTool).toHaveBeenCalledExactlyOnceWith("chorus_rotate_api_key");
    expect(client.disconnect).toHaveBeenCalledOnce();
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({
      agents: [agents[0], { ...agents[1], apiKey: replacement }],
      browseRoots: ["/workspace"],
    });
    expect(statSync(loginPath).mode & 0o777).toBe(0o600);
    expect(stdout.write).toHaveBeenCalledExactlyOnceWith(realpathSync(loginPath) + "\n" + expiresOldKeyAt + "\n");
    expect(stderr.write).not.toHaveBeenCalled();
    expect(readdirSync(root)).toEqual(["daemon.json"]);
  });

  it("resolves a padded profile and inherits a URL when the entry's URL is blank", async () => {
    env.CHORUS_AGENT_PROFILE = "current";
    const entry = { agentName: " current ", apiKey: oldKey, url: " " };
    writeFileSync(loginPath, JSON.stringify({ url, agents: [entry] }));
    expect(await run()).toBe(0);
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({
      url,
      agents: [{ ...entry, apiKey: replacement }],
    });
  });

  it("refuses to rotate a shared default inherited by an agent on another server", async () => {
    env.CHORUS_AGENT_PROFILE = "current";
    const original = JSON.stringify({
      url,
      apiKey: oldKey,
      agents: [{ agentName: "current" }, { agentName: "other", url: "https://other.test" }],
    });
    writeFileSync(loginPath, original);
    expect(await run()).toBe(2);
    expect(client.callTool).not.toHaveBeenCalled();
    expect(readFileSync(loginPath, "utf8")).toBe(original);
  });

  it("refuses an inherited key when the flat resolver still uses it at another origin", async () => {
    env.CHORUS_AGENT_PROFILE = "current";
    const original = JSON.stringify({
      url: "https://other.test", apiKey: oldKey,
      agents: [{ agentName: "current", url }],
    });
    writeFileSync(loginPath, original);
    expect(await run()).toBe(2);
    expect(client.callTool).not.toHaveBeenCalled();
    expect(readFileSync(loginPath, "utf8")).toBe(original);
  });

  it.each(["explicit", "inherited"])("rotates same-server stored copies when %s is selected", async (profile) => {
    env.CHORUS_AGENT_PROFILE = profile;
    const original = {
      url, apiKey: oldKey,
      agents: [{ agentName: "explicit", apiKey: oldKey }, { agentName: "inherited" }],
    };
    writeFileSync(loginPath, JSON.stringify(original));
    expect(await run()).toBe(0);
    expect(client.callTool).toHaveBeenCalledOnce();
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({
      ...original, apiKey: replacement,
      agents: [{ ...original.agents[0], apiKey: replacement }, original.agents[1]],
    });
  });

  it("rotates the profile and its matching defaults after daemon install", async () => {
    const agent = { agentName: "current", url, apiKey: oldKey };
    writeFileSync(loginPath, JSON.stringify({ agents: [agent] }));
    expect((await resolveInstallCredentials({}, {}, {
      loginPath,
      validate: async () => ({ uuid: "agent", name: "Agent" }),
    })).ok).toBe(true);
    expect(await run()).toBe(0);
    const saved = JSON.parse(readFileSync(loginPath, "utf8"));
    expect(saved.apiKey).toBe(replacement);
    expect(saved.agents).toEqual([{ ...agent, apiKey: replacement }]);
  });

  it("refuses a shared default without a persisted URL for multiple inheriting profiles", async () => {
    env.CHORUS_AGENT_PROFILE = "current";
    const original = JSON.stringify({
      apiKey: oldKey,
      agents: [{ agentName: "current" }, { agentName: "other" }],
    });
    writeFileSync(loginPath, original);
    expect(await run()).toBe(2);
    expect(client.callTool).not.toHaveBeenCalled();
    expect(readFileSync(loginPath, "utf8")).toBe(original);
  });

  it("refuses a concurrent rotation of another entry in the same file", async () => {
    const otherKey = "cho_" + "c".repeat(43);
    const agents = [{ agentName: "current", url, apiKey: oldKey }, { agentName: "other", url, apiKey: otherKey }];
    writeFileSync(loginPath, JSON.stringify({ agents }));
    const pending = Promise.withResolvers();
    client.callTool.mockReturnValueOnce(pending.promise);
    const first = run();
    try {
      const result = await rotateAgentKey([], { stdout, stderr, env: { ...env, CHORUS_API_KEY: otherKey }, loginPath, makeClient });
      expect(result).toBe(2);
      expect(client.callTool).toHaveBeenCalledOnce();
    } finally {
      pending.resolve({ apiKey: replacement, expiresOldKeyAt });
      await first;
    }
    expect(JSON.parse(readFileSync(loginPath, "utf8")).agents).toEqual([
      { ...agents[0], apiKey: replacement }, agents[1],
    ]);
  });

  it.each([
    ["default fields", (path) => updateDaemonConfig({ browseRoots: ["/new"] }, { path })],
    ["agent append", (path) => appendAgentConfig({ apiKey: "cho_added" }, { path })],
    ["agent settings", (path) => updateAgentSettings({ apiKey: oldKey, daemonWake: false }, { path })],
  ])("serializes rotation with writes to daemon %s", async (_operation, writeConfig) => {
    const original = JSON.stringify({ agents: [
      { agentName: "current", url, apiKey: oldKey },
      { agentName: "other", url, apiKey: "cho_other" },
    ] });
    writeFileSync(loginPath, original);
    const pending = Promise.withResolvers();
    client.callTool.mockReturnValueOnce(pending.promise);
    const rotation = run();
    try {
      expect(() => writeConfig(loginPath, { stdout, stderr })).toThrow(/credential file is locked/i);
      expect(readFileSync(loginPath, "utf8")).toBe(original);
    } finally {
      pending.resolve({ apiKey: replacement, expiresOldKeyAt });
      expect(await rotation).toBe(0);
    }
    expect(JSON.parse(readFileSync(loginPath, "utf8")).agents[0].apiKey).toBe(replacement);
  });

  it("returns a normal failure when removal encounters a locked daemon file", () => {
    writeFileSync(loginPath, JSON.stringify({ agents: [{ agentName: "current", url, apiKey: oldKey }] }));
    const lock = acquireCredentialFileLock(loginPath);
    try {
      expect(removeAgent(["current"], { loginPath, stdout, stderr })).toBe(1);
      expect(stderr.write).toHaveBeenCalledWith(expect.stringMatching(/credential file is locked/i));
      expect(JSON.parse(readFileSync(loginPath, "utf8")).agents).toHaveLength(1);
    } finally {
      lock.release();
    }
  });

  it.each([false, true])("returns a normal lock failure from login with add=%s", async (add) => {
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    vi.stubEnv("CHORUS_DAEMON_CONFIG_PATH", loginPath);
    const lock = acquireCredentialFileLock(loginPath);
    try {
      const errLog = vi.fn();
      expect(await runLogin({ url, apiKey: replacement, agent: "codex", add }, {
        validate: async () => ({ uuid: "agent", name: "Agent" }),
        errLog,
      })).toBe(1);
      expect(errLog).toHaveBeenCalledWith(expect.stringMatching(/credential file is locked/i));
      expect(JSON.parse(readFileSync(loginPath, "utf8")).apiKey).toBe(oldKey);
    } finally {
      lock.release();
      vi.unstubAllEnvs();
    }
  });

  it("rotates an unambiguous single inherited key when the current URL comes from the environment", async () => {
    const original = { apiKey: oldKey, agents: [{ agentName: "current" }] };
    writeFileSync(loginPath, JSON.stringify(original));
    env.CHORUS_AGENT_PROFILE = "current";
    expect(await run()).toBe(0);
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({ ...original, apiKey: replacement });
  });

  it.each([false, true])("preserves a rotation completed during login with add=%s", async (add) => {
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    vi.stubEnv("CHORUS_DAEMON_CONFIG_PATH", loginPath);
    try {
      const errLog = vi.fn();
      expect(await runLogin({ url, apiKey: oldKey, agent: "codex", add }, {
        validate: async () => {
          expect(await run()).toBe(0);
          return { uuid: "agent", name: "Agent" };
        },
        log: vi.fn(), errLog,
      })).toBe(1);
      expect(errLog).toHaveBeenCalledWith(expect.stringMatching(/credentials changed/i));
      expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({ url, apiKey: replacement });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("preserves a rotation completed while seeding an agent", async () => {
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    vi.stubEnv("CHORUS_DAEMON_CONFIG_PATH", loginPath);
    try {
      const outcomes = await seedCredentials({
        selection: ["codex"], env, io: { isTTY: false },
        resolveInstallCwds: async () => [],
        validateCredentials: async () => {
          expect(await run()).toBe(0);
          return { uuid: "agent", name: "Agent" };
        },
        writeCodexEnv: vi.fn(),
      });
      expect(outcomes).toEqual([expect.objectContaining({
        action: "failed", detail: expect.stringMatching(/credentials changed/i),
      })]);
      expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({ url, apiKey: replacement });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rotates the flat daemon credential alongside independently keyed profiles", async () => {
    const agents = [{ agentName: "other", apiKey: "cho_other", url }];
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey, agents }));
    expect(await run()).toBe(0);
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({ url, apiKey: replacement, agents });
  });

  it("preserves an explicit dotenv rotation completed while seeding Codex", async () => {
    mkdirSync(env.CODEX_HOME);
    const envPath = join(env.CODEX_HOME, ".env");
    writeFileSync(envPath, `CHORUS_URL=${url}\nCHORUS_API_KEY=${oldKey}\n`);
    vi.stubEnv("CHORUS_DAEMON_CONFIG_PATH", loginPath);
    try {
      const outcomes = await seedCredentials({
        selection: ["codex"], env, io: { isTTY: false },
        resolveInstallCwds: async () => ({ cwds: [] }),
        validateCredentials: async () => {
          expect(await run("--env-file", envPath)).toBe(0);
          return { uuid: "agent", name: "Agent" };
        },
      });
      expect(outcomes).toEqual([expect.objectContaining({
        action: "failed", detail: expect.stringMatching(/credentials changed/i),
      })]);
      expect(readFileSync(envPath, "utf8")).toContain(`CHORUS_API_KEY=${replacement}\n`);
      expect(() => readFileSync(loginPath, "utf8")).toThrow(expect.objectContaining({ code: "ENOENT" }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "seeds daemon credentials when the optional dotenv directory is read-only",
    async () => {
      mkdirSync(env.CODEX_HOME);
      const envPath = join(env.CODEX_HOME, ".env");
      const content = `CHORUS_URL=${url}\nCHORUS_API_KEY=${oldKey}\n`;
      writeFileSync(envPath, content);
      vi.stubEnv("CHORUS_DAEMON_CONFIG_PATH", loginPath);
      chmodSync(env.CODEX_HOME, 0o500);
      try {
        const outcomes = await seedCredentials({
          selection: ["codex"], env, io: { isTTY: false },
          resolveInstallCwds: async () => ({ cwds: [] }),
          validateCredentials: async () => ({ uuid: "agent", name: "Agent" }),
        });
        expect(outcomes).toEqual([expect.objectContaining({
          action: "seeded", detail: expect.stringMatching(/could not write/i),
        })]);
        expect(JSON.parse(readFileSync(loginPath, "utf8")).agents[0].apiKey).toBe(oldKey);
        expect(readFileSync(envPath, "utf8")).toBe(content);
      } finally {
        chmodSync(env.CODEX_HOME, 0o700);
        vi.unstubAllEnvs();
      }
    },
  );

  it("serializes explicit dotenv rotation with the existing dotenv writer", async () => {
    const envPath = join(root, ".env");
    const original = `CHORUS_API_KEY=${oldKey}\n`;
    writeFileSync(envPath, original);
    const pending = Promise.withResolvers();
    client.callTool.mockReturnValueOnce(pending.promise);
    const rotation = run("--env-file", envPath);
    try {
      expect(() => upsertDotenvFile({ path: envPath, managed: { OTHER: "value" } }))
        .toThrow(/credential file is locked/i);
      expect(readFileSync(envPath, "utf8")).toBe(original);
    } finally {
      pending.resolve({ apiKey: replacement, expiresOldKeyAt });
      expect(await rotation).toBe(0);
    }
    upsertDotenvFile({ path: envPath, managed: { OTHER: "value" } });
    expect(readFileSync(envPath, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\nOTHER=value\n`);
  });

  it.skipIf(process.platform === "win32")("preserves the existing daemon writer's symlink replacement behavior", () => {
    const linkedConfig = join(root, "original.json");
    const original = JSON.stringify({ url, apiKey: oldKey });
    writeFileSync(linkedConfig, original);
    symlinkSync(linkedConfig, loginPath);
    updateDaemonConfig({ browseRoots: ["/local"] }, { path: loginPath });
    expect(lstatSync(loginPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(linkedConfig, "utf8")).toBe(original);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "preserves existing writes through a symlink from a read-only target directory",
    async () => {
      const directory = join(root, "read-only");
      const linkedConfig = join(directory, "original.json");
      mkdirSync(directory);
      const original = JSON.stringify({ url, apiKey: oldKey });
      writeFileSync(linkedConfig, original);
      symlinkSync(linkedConfig, loginPath);
      chmodSync(directory, 0o500);
      try {
        expect(await run()).toBe(2);
        expect(client.callTool).not.toHaveBeenCalled();
        updateDaemonConfig({ browseRoots: ["/local"] }, { path: loginPath });
        expect(lstatSync(loginPath).isSymbolicLink()).toBe(false);
        expect(readFileSync(linkedConfig, "utf8")).toBe(original);
      } finally {
        chmodSync(directory, 0o700);
      }
    },
  );

  it.each(["login file", "the environment"])("refuses to save a key from %s rotated during install validation", async (source) => {
    const installEnv = source === "the environment" ? { CHORUS_URL: url, CHORUS_API_KEY: oldKey } : {};
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    const install = await resolveInstallCredentials({}, installEnv, {
      loginPath,
      validate: async () => {
        expect(await run()).toBe(0);
        return { uuid: "agent", name: "Agent" };
      },
    });
    expect(install.ok).toBe(false);
    expect(JSON.parse(readFileSync(loginPath, "utf8")).apiKey).toBe(replacement);
  });

  it("detects a rotated environment key stored after the first profile during install", async () => {
    const original = { agents: [
      { agentName: "other", url, apiKey: "cho_other" },
      { agentName: "current", url, apiKey: oldKey },
    ] };
    writeFileSync(loginPath, JSON.stringify(original));
    const install = await resolveInstallCredentials({}, { CHORUS_URL: url, CHORUS_API_KEY: oldKey }, {
      loginPath,
      validate: async () => {
        expect(await run()).toBe(0);
        return { uuid: "agent", name: "Agent" };
      },
    });
    expect(install.ok).toBe(false);
    expect(JSON.parse(readFileSync(loginPath, "utf8"))).toEqual({
      agents: [original.agents[0], { ...original.agents[1], apiKey: replacement }],
    });
  });

  it("detects a change to the daemon key during early install credential resolution", async () => {
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    const install = await resolveInstallCredentials({}, { CHORUS_URL: url, CHORUS_API_KEY: oldKey }, {
      loginPath,
      resolve: (flags, options) => {
        const creds = resolveCredentials(flags, options);
        writeFileSync(loginPath, JSON.stringify({ url, apiKey: replacement }));
        return creds;
      },
      validate: async () => ({ uuid: "agent", name: "Agent" }),
    });
    expect(install.ok).toBe(false);
    expect(JSON.parse(readFileSync(loginPath, "utf8")).apiKey).toBe(replacement);
  });

  it("preserves a rotation while daemon install validates an additional agent", async () => {
    const otherKey = "cho_" + "c".repeat(43);
    const answers = ["yes", url, oldKey, "no"];
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: otherKey, agents: [{ url, apiKey: oldKey }] }));
    const errLog = vi.fn();
    const result = await resolveInstallCredentials({ add: true, agent: "codex" }, {}, {
      isTTY: true, loginPath, errLog,
      prompt: async () => answers.shift(),
      validate: async ({ apiKey }) => {
        if (apiKey === oldKey) expect(await run()).toBe(0);
        return { uuid: "agent", name: "Agent" };
      },
    });
    expect(result.ok).toBe(true);
    expect(errLog).toHaveBeenCalledWith(expect.stringMatching(/credentials changed/i));
    expect(JSON.parse(readFileSync(loginPath, "utf8")).agents).toEqual([{ url, apiKey: replacement }]);
  });

  it("preserves dotenv quoting, unrelated settings and CRLF in an explicit file", async () => {
    const envFile = join(root, ".env");
    const content = `CHORUS_URL=${url}\r\nexport CHORUS_API_KEY = '${oldKey}' # active\r\n OTHER=value\r\n`;
    writeFileSync(envFile, content);
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    expect(await run("--env-file", envFile)).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(content.replace(oldKey, replacement));
    expect(JSON.parse(readFileSync(loginPath, "utf8")).apiKey).toBe(oldKey);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
  });

  it("discovers a unique matching Codex-family dotenv when the daemon has no match", async () => {
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\n`);
  });

  it("discovers matching dotenv when the daemon config path names a directory", async () => {
    mkdirSync(loginPath);
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\n`);
  });

  it("discovers matching dotenv when the daemon config parent is a file", async () => {
    writeFileSync(loginPath, "not a directory");
    loginPath = join(loginPath, "daemon.json");
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\n`);
  });

  it.skipIf(process.platform === "win32")("discovers matching dotenv when the daemon config has a symlink loop", async () => {
    symlinkSync(loginPath, loginPath);
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\n`);
  });

  it("prefers the matching dotenv to an incomplete flat daemon credential beside other profiles", async () => {
    const daemon = JSON.stringify({ apiKey: oldKey, agents: [{ url, apiKey: "cho_other" }] });
    writeFileSync(loginPath, daemon);
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_URL=${url}\nCHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toContain(`CHORUS_API_KEY=${replacement}\n`);
    expect(readFileSync(loginPath, "utf8")).toBe(daemon);
  });

  it("discovers a matching Codex dotenv when the daemon JSON is malformed", async () => {
    writeFileSync(loginPath, "{malformed");
    mkdirSync(env.CODEX_HOME);
    const envFile = join(env.CODEX_HOME, ".env");
    writeFileSync(envFile, `CHORUS_API_KEY=${oldKey}\n`);
    expect(await run()).toBe(0);
    expect(readFileSync(envFile, "utf8")).toBe(`CHORUS_API_KEY=${replacement}\n`);
    expect(readFileSync(loginPath, "utf8")).toBe("{malformed");
  });

  it.each(["transport failure", "invalid tool response"])("leaves the original file untouched on %s", async (failure) => {
    const original = JSON.stringify({ url, apiKey: oldKey });
    writeFileSync(loginPath, original, { mode: 0o640 });
    if (failure === "transport failure") {
      client.callTool.mockRejectedValueOnce(new Error(oldKey + replacement));
    } else {
      client.callTool.mockResolvedValueOnce({ apiKey: replacement, expiresOldKeyAt: oldKey });
    }
    expect(await run()).toBe(1);
    expect(readFileSync(loginPath, "utf8")).toBe(original);
    expect(statSync(loginPath).mode & 0o777).toBe(0o640);
    expect(readdirSync(root)).toEqual(["daemon.json"]);
    expect(stdout.write).not.toHaveBeenCalled();
    expect(JSON.stringify(stderr.write.mock.calls)).not.toContain(oldKey);
    expect(JSON.stringify(stderr.write.mock.calls)).not.toContain(replacement);
  });

  it("keeps the old daemon file when staging the replacement fails", async () => {
    const original = JSON.stringify({ url, apiKey: oldKey });
    writeFileSync(loginPath, original);
    client.callTool.mockImplementationOnce(() => {
      const scratch = readdirSync(root).find((entry) => entry.startsWith(".chorus-rotation-"));
      rmSync(join(root, scratch), { recursive: true });
      return { apiKey: replacement, expiresOldKeyAt };
    });
    expect(await run()).toBe(1);
    expect(readFileSync(loginPath, "utf8")).toBe(original);
    expect(readdirSync(root)).toEqual(["daemon.json"]);
    expect(stdout.write).not.toHaveBeenCalled();
    expect(JSON.stringify(stderr.write.mock.calls)).not.toContain(replacement);
  });

  it("declines an invalid key before contacting the server", async () => {
    env.CHORUS_API_KEY = "bad-key";
    expect(await run()).toBe(2);
    expect(makeClient).not.toHaveBeenCalled();
    expect(stdout.write).not.toHaveBeenCalled();
  });

  it("declines a duplicate dotenv assignment before contacting the server", async () => {
    const envFile = join(root, ".env");
    const original = `CHORUS_API_KEY=cho_other\nCHORUS_API_KEY=${oldKey}\n`;
    writeFileSync(envFile, original);
    expect(await run("--env-file", envFile)).toBe(2);
    expect(makeClient).not.toHaveBeenCalled();
    expect(readFileSync(envFile, "utf8")).toBe(original);
  });

  it("preserves a file whose credential was changed while the request was in flight", async () => {
    const changed = JSON.stringify({ url, apiKey: "cho_other" });
    writeFileSync(loginPath, JSON.stringify({ url, apiKey: oldKey }));
    client.callTool.mockImplementationOnce(() => {
      writeFileSync(loginPath, changed);
      return { apiKey: replacement, expiresOldKeyAt };
    });
    expect(await run()).toBe(1);
    expect(readFileSync(loginPath, "utf8")).toBe(changed);
  });
});
