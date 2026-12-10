import { describe, it, expect, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  USAGE_URL,
  OAUTH_BETA,
  LOOP_INTERVAL_MS,
  LOOP_JITTER_MS,
  DEFAULT_RETRY_AFTER_MS,
  claudeCredentialsPath,
  collectLoop,
  collectOnce,
  parsePlanLimitsArgs,
  MAX_DEFERRAL_MS,
  parseRetryAfter,
  runPlanLimits,
  stateFilePath,
} from "../plan-limit-collector.mjs";
import { planLimitSnapshotSchema } from "../../src/services/plan-limit.service.ts";

const USAGE_BODY = JSON.parse(
  readFileSync(new URL("./fixtures/plan-limits/claude-oauth-usage.json", import.meta.url), "utf8"),
).body;
const TOKEN = "sk-ant-oat01-SENTINEL-SEAT-TOKEN-7f3a";
const CHORUS_KEY = "cho_SENTINEL-CHORUS-KEY-91bd";
const DAEMON_TOKEN = "sk-ant-oat01-DAEMON-ENV-TOKEN-never-read";
const HOME = "/home/tester";
const CREDS_PATH = `${HOME}/.claude/.credentials.json`;
const STATE_PATH = `${HOME}/.chorus/plan-limits-state.json`;
const NOW = new Date("2026-12-09T16:18:19.000Z");

const response = (status, body = "", headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

/** In-memory box: files, fetch script, captured logs and writes. */
function box({ files = { [CREDS_PATH]: JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: 1 } }) }, usage, report, env = {} } = {}) {
  const store = new Map(Object.entries(files));
  const writes = [];
  const logs = [];
  const calls = [];
  const fs = {
    readFile: vi.fn(async (p) => {
      if (!store.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
      return store.get(p);
    }),
    writeFile: vi.fn(async (p, data, opts) => { store.set(p, data); writes.push({ path: p, data, opts }); }),
    mkdir: vi.fn(async () => {}),
    rename: vi.fn(async (from, to) => { store.set(to, store.get(from)); store.delete(from); }),
  };
  const fetch = vi.fn(async (url, init) => {
    calls.push({ url, init });
    if (url === USAGE_URL) return typeof usage === "function" ? usage() : (usage ?? response(200, USAGE_BODY));
    return typeof report === "function" ? report() : (report ?? response(202, { success: true }));
  });
  const deps = {
    env: { CLAUDE_CODE_OAUTH_TOKEN: DAEMON_TOKEN, ...env },
    home: HOME,
    fs,
    fetch,
    now: () => NOW,
    log: (line) => logs.push(line),
    resolveCreds: vi.fn(() => ({ url: "http://chorus.test:8637/", apiKey: CHORUS_KEY, label: "Homer" })),
    sleep: vi.fn(async () => {}),
    random: () => 0.5,
  };
  return { deps, store, writes, logs, calls, fs };
}

const usageCalls = (b) => b.calls.filter((c) => c.url === USAGE_URL);
const reportCalls = (b) => b.calls.filter((c) => c.url !== USAGE_URL);

describe("collectOnce", () => {
  it("posts one C1 seat snapshot with both windows to C3 with the agent's key", async () => {
    const b = box();
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "posted" });

    const [usage] = usageCalls(b);
    expect(usage.init.method).toBe("GET");
    expect(usage.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, "anthropic-beta": OAUTH_BETA });

    const [post] = reportCalls(b);
    expect(post.url).toBe("http://chorus.test:8637/api/agent-report/plan-limits");
    expect(post.init.headers.Authorization).toBe(`Bearer ${CHORUS_KEY}`);
    const body = JSON.parse(post.init.body);
    expect(body).toEqual({
      credentialKind: "seat",
      source: "claude_code",
      observedAt: NOW.toISOString(),
      windows: [
        { window: "five_hour", usedPercent: 18, resetsAt: "2026-12-09T20:59:59.513Z", status: null },
        { window: "seven_day", usedPercent: 35, resetsAt: "2026-12-15T17:59:59.513Z", status: null },
      ],
    });
    expect(planLimitSnapshotSchema.safeParse(body).success).toBe(true);
    for (const key of ["agentUuid", "agentName", "credentialKey"]) expect(body).not.toHaveProperty(key);
    expect(b.logs).toHaveLength(1);
    expect(b.logs[0]).toContain("posted seat snapshot (five_hour 18%, seven_day 35%)");
    expect(b.writes).toEqual([]);
  });

  it("reads the credentials file from CLAUDE_CONFIG_DIR when set", async () => {
    const b = box({
      files: { "/cfg/.credentials.json": JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }) },
      env: { CLAUDE_CONFIG_DIR: "/cfg" },
    });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "posted" });
    expect(b.fs.readFile).toHaveBeenCalledWith("/cfg/.credentials.json");
  });

  it.each([
    ["a missing credentials file", {}],
    ["a credentials file without claudeAiOauth", { [CREDS_PATH]: JSON.stringify({ mcpOAuth: { figma: {} } }) }],
    ["an empty accessToken", { [CREDS_PATH]: JSON.stringify({ claudeAiOauth: { accessToken: "" } }) }],
    ["an unparseable credentials file", { [CREDS_PATH]: "{not json" }],
  ])("is a clean no-op for %s and never falls back to an env token", async (_label, files) => {
    const b = box({ files });
    const result = await collectOnce({}, b.deps);
    expect(result.outcome).toBe("no-login");
    expect(b.calls).toEqual([]);
    expect(b.deps.resolveCreds).not.toHaveBeenCalled();
    expect(b.logs).toHaveLength(1);
    expect(b.logs.join("\n")).not.toContain(DAEMON_TOKEN);
  });

  it("posts nothing and never refreshes on a 401", async () => {
    const b = box({ usage: response(401, { error: "expired" }) });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "expired" });
    expect(usageCalls(b)).toHaveLength(1);
    expect(reportCalls(b)).toEqual([]);
    expect(b.writes).toEqual([]);
    expect(b.logs).toHaveLength(1);
  });

  it.each([
    ["delta seconds", "120", "2026-12-09T16:20:19.000Z"],
    ["an HTTP date", "Wed, 09 Dec 2026 17:00:00 GMT", "2026-12-09T17:00:00.000Z"],
    ["no header (one-hour default)", undefined, new Date(NOW.getTime() + DEFAULT_RETRY_AFTER_MS).toISOString()],
  ])("on 429 with %s persists notBefore (mode 600) and skips the endpoint until it passes", async (_l, header, expected) => {
    const b = box({ usage: response(429, "", header === undefined ? {} : { "retry-after": header }) });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "throttled" });
    expect(reportCalls(b)).toEqual([]);
    expect(b.writes).toHaveLength(1);
    expect(b.writes[0].path).toBe(`${STATE_PATH}.tmp`);
    expect(b.writes[0].opts).toEqual({ mode: 0o600 });
    expect(b.fs.rename).toHaveBeenCalledWith(`${STATE_PATH}.tmp`, STATE_PATH);
    expect(b.store.has(`${STATE_PATH}.tmp`)).toBe(false);
    expect(JSON.parse(b.store.get(STATE_PATH))).toEqual({ notBefore: expected });

    // A run before notBefore makes no request at all.
    b.deps.now = () => new Date(new Date(expected).getTime() - 1000);
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "deferred" });
    expect(usageCalls(b)).toHaveLength(1);

    // Once it passes, the endpoint is called again.
    b.deps.now = () => new Date(new Date(expected).getTime() + 1000);
    b.deps.fetch.mockImplementation(async (url, init) => {
      b.calls.push({ url, init });
      return url === USAGE_URL ? response(200, USAGE_BODY) : response(202, {});
    });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "posted" });
    expect(usageCalls(b)).toHaveLength(2);
  });

  it.each([
    ["an unparseable huge delta", "99999999999999", NOW.getTime() + DEFAULT_RETRY_AFTER_MS],
    ["a digit string beyond Number range", "9".repeat(400), NOW.getTime() + DEFAULT_RETRY_AFTER_MS],
    ["a far-future HTTP date", "Wed, 09 Dec 2099 17:00:00 GMT", NOW.getTime() + MAX_DEFERRAL_MS],
    ["a delta beyond the cap", "999999", NOW.getTime() + MAX_DEFERRAL_MS],
    ["a past HTTP date", "Wed, 09 Dec 2020 17:00:00 GMT", NOW.getTime() + DEFAULT_RETRY_AFTER_MS],
    ["a zero delta (retry now)", "0", NOW.getTime()],
  ])("on 429 with %s saves a valid, capped notBefore", async (_l, header, expectedMs) => {
    const b = box({ usage: response(429, "", { "retry-after": header }) });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "throttled" });
    expect(JSON.parse(b.store.get(STATE_PATH))).toEqual({ notBefore: new Date(expectedMs).toISOString() });
    expect(b.logs).toHaveLength(1);
    expect(b.logs[0]).toContain("throttled (429)");
  });

  it("keeps the 429 state for a CLAUDE_CONFIG_DIR separate from the default", async () => {
    const b = box({
      files: { "/cfg/.credentials.json": JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }) },
      env: { CLAUDE_CONFIG_DIR: "/cfg" },
      usage: response(429, "", { "retry-after": "60" }),
    });
    await collectOnce({}, b.deps);
    expect(b.store.has(STATE_PATH)).toBe(false);
    expect(b.store.has(stateFilePath(HOME, { CLAUDE_CONFIG_DIR: "/cfg" }))).toBe(true);
  });

  it("logs without throwing when the state write fails", async () => {
    const b = box({ usage: response(429, "", { "retry-after": "99999999999999" }) });
    b.fs.writeFile.mockRejectedValue(Object.assign(new Error("denied"), { code: "EACCES" }));
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "throttled" });
    expect(b.logs).toEqual([expect.stringContaining("state write failed: EACCES")]);
  });

  it("caps a far-future notBefore read from the state file", async () => {
    const b = box({
      files: {
        [CREDS_PATH]: JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }),
        [STATE_PATH]: JSON.stringify({ notBefore: "2099-01-01T00:00:00.000Z" }),
      },
    });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "deferred" });
    const capped = new Date(NOW.getTime() + MAX_DEFERRAL_MS).toISOString();
    expect(JSON.parse(b.store.get(STATE_PATH))).toEqual({ notBefore: capped });
    expect(usageCalls(b)).toHaveLength(0);

    // The cap is persisted, so the window ends 24 h after the first read and does not roll forward.
    b.deps.now = () => new Date(NOW.getTime() + MAX_DEFERRAL_MS + 1000);
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "posted" });
  });

  it.each([
    ["user:pa55-SENTINEL@chorus.test:8637", "http://user:pa55-SENTINEL@chorus.test:8637/"],
    ["password only", "http://:pa55-SENTINEL@chorus.test/"],
  ])("skips a Chorus URL with userinfo (%s) without logging the password", async (_l, url) => {
    const b = box();
    b.deps.resolveCreds.mockImplementation(() => ({ url, apiKey: CHORUS_KEY }));
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "bad-chorus-url" });
    expect(b.calls).toEqual([]);
    expect(b.logs).toHaveLength(1);
    expect(b.logs.join("\n")).not.toContain("pa55-SENTINEL");
  });

  it("posts nothing on a network error", async () => {
    const b = box({ usage: () => { throw new TypeError("fetch failed"); } });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "network-error" });
    expect(reportCalls(b)).toEqual([]);
    expect(b.logs).toHaveLength(1);
  });

  it.each([500, 403, 404])("posts nothing on HTTP %i", async (status) => {
    const b = box({ usage: response(status, "oops") });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "http-error" });
    expect(reportCalls(b)).toEqual([]);
  });

  it.each([
    ["non-JSON", "<html>"],
    ["no windows", { extra_usage: { utilization: null, resets_at: null } }],
    ["a string utilization", { five_hour: { utilization: "18", resets_at: null } }],
    ["a bad reset date", { five_hour: { utilization: 18, resets_at: "soon" } }],
  ])("posts nothing on an unparseable body (%s)", async (_label, body) => {
    const b = box({ usage: response(200, body) });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "unparseable" });
    expect(reportCalls(b)).toEqual([]);
  });

  it("does not call the usage endpoint when Chorus credentials cannot be resolved", async () => {
    const b = box();
    b.deps.resolveCreds.mockImplementation(() => { throw new Error("Multiple agents are configured\nmore"); });
    expect(await collectOnce({ agent: undefined }, b.deps)).toEqual({ outcome: "no-chorus-creds" });
    expect(b.calls).toEqual([]);
    expect(b.logs).toEqual([expect.stringContaining("Multiple agents are configured")]);
  });

  it("passes --agent through to credential resolution", async () => {
    const b = box();
    await collectOnce({ agent: "Homer" }, b.deps);
    expect(b.deps.resolveCreds).toHaveBeenCalledWith({ agent: "Homer" }, {});
  });

  it("logs one line and exits cleanly when the Chorus report is rejected", async () => {
    const b = box({ report: response(400, { success: false }) });
    expect(await collectOnce({}, b.deps)).toEqual({ outcome: "report-failed" });
    expect(b.logs).toEqual([expect.stringContaining("HTTP 400")]);
  });

  it("never leaks the seat token or Chorus key into logs, Chorus requests or written files", async () => {
    const scenarios = [
      {},
      { usage: response(401) },
      { usage: response(429, "", { "retry-after": "60" }) },
      { usage: () => { throw new Error(`boom ${TOKEN}`); } },
      { usage: response(200, `{"echo":"${TOKEN}"}`) },
      { report: () => { throw new Error(`refused ${CHORUS_KEY}`); } },
    ];
    for (const s of scenarios) {
      const b = box(s);
      await collectOnce({}, b.deps);
      const logs = b.logs.join("\n");
      const chorus = JSON.stringify(reportCalls(b).map((c) => ({ ...c.init, signal: undefined })));
      const files = JSON.stringify(b.writes);
      for (const secret of [TOKEN, CHORUS_KEY, DAEMON_TOKEN]) {
        expect(logs).not.toContain(secret);
        expect(files).not.toContain(secret);
      }
      expect(chorus).not.toContain(TOKEN);
      expect(chorus).not.toContain(DAEMON_TOKEN);
    }
  });
});

describe("collectLoop", () => {
  it("sleeps 0-60 s of jitter before the first run, then 15 minutes plus jitter between runs", async () => {
    const b = box();
    const draws = [0.25, 0, 0.999999, 0.5];
    b.deps.random = () => draws.shift();
    await collectLoop({ maxRuns: 4 }, b.deps);
    expect(usageCalls(b)).toHaveLength(4);
    expect(b.deps.sleep.mock.calls.map(([ms]) => ms)).toEqual([
      15_000,
      LOOP_INTERVAL_MS,
      LOOP_INTERVAL_MS + LOOP_JITTER_MS,
      LOOP_INTERVAL_MS + 30_000,
    ]);
  });

  it("makes no request before the initial jitter sleep has finished", async () => {
    const b = box();
    let callsAtFirstSleep = -1;
    b.deps.sleep.mockImplementationOnce(async () => { callsAtFirstSleep = b.calls.length; });
    await collectLoop({ maxRuns: 1 }, b.deps);
    expect(callsAtFirstSleep).toBe(0);
    expect(usageCalls(b)).toHaveLength(1);
  });

  it("keeps looping after a failed run", async () => {
    const b = box({ usage: () => { throw new Error("down"); } });
    await collectLoop({ maxRuns: 2 }, b.deps);
    expect(usageCalls(b)).toHaveLength(2);
  });
});

describe("arguments and helpers", () => {
  it.each([
    [["collect"], { action: "collect", loop: false }],
    [["collect", "--loop"], { action: "collect", loop: true }],
    [["collect", "--agent", "Homer"], { action: "collect", loop: false, agent: "Homer" }],
    [["collect", "--agent=Homer", "--loop"], { action: "collect", loop: true, agent: "Homer" }],
    [["--help"], { help: true }],
  ])("parses %j", (argv, expected) => {
    expect(parsePlanLimitsArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [["probe"]], [["collect", "--bogus"]], [["collect", "--agent"]]])("rejects %j with exit 2", async (argv) => {
    const err = { write: vi.fn() };
    const b = box();
    expect(await runPlanLimits(argv, { stderr: err, stdout: { write() {} } }, b.deps)).toBe(2);
    expect(b.calls).toEqual([]);
  });

  it("parseRetryAfter returns null for garbage", () => {
    expect(parseRetryAfter("soon", NOW)).toBeNull();
    expect(parseRetryAfter(null, NOW)).toBeNull();
  });

  it("stateFilePath keys the file by a short hash of CLAUDE_CONFIG_DIR, else keeps the default name", () => {
    expect(stateFilePath(HOME, {})).toBe(STATE_PATH);
    expect(stateFilePath(HOME, { CLAUDE_CONFIG_DIR: "  " })).toBe(STATE_PATH);
    const a = stateFilePath(HOME, { CLAUDE_CONFIG_DIR: "/cfg/a" });
    expect(a).toMatch(/\/\.chorus\/plan-limits-state-[0-9a-f]{8}\.json$/);
    expect(stateFilePath(HOME, { CLAUDE_CONFIG_DIR: "/cfg/a" })).toBe(a);
    expect(stateFilePath(HOME, { CLAUDE_CONFIG_DIR: "/cfg/b" })).not.toBe(a);
  });

  it("claudeCredentialsPath defaults to ~/.claude", () => {
    expect(claudeCredentialsPath({}, HOME)).toBe(CREDS_PATH);
    expect(claudeCredentialsPath({ CLAUDE_CONFIG_DIR: "  " }, HOME)).toBe(CREDS_PATH);
  });
});

describe("chorus plan-limits entry", () => {
  const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const run = (args, home) => spawnSync(process.execPath, [join(repo, "chorus.mjs"), "plan-limits", ...args], {
    env: { PATH: process.env.PATH, HOME: home, NO_COLOR: "1" }, encoding: "utf8", timeout: 15000,
  });

  it("is a clean no-op on a box with no stored login", () => {
    const home = mkdtempSync(join(tmpdir(), "chorus-plan-limits-"));
    try {
      const r = run(["collect"], home);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.trim().split("\n")).toEqual([expect.stringContaining("skipped: no stored Claude login")]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("exits 2 on a usage error", () => {
    const r = run(["nope"], tmpdir());
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("chorus plan-limits collect");
  });
});
