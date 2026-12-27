import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import * as nodeModule from "node:module";
import path from "node:path";
import { NextRequest } from "next/server";

// Every password here is made up.

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() },
}));
vi.mock("@/lib/logger", () => {
  mockLogger.child.mockReturnValue(mockLogger);
  return { default: mockLogger };
});

const REDIS_VARIABLES = ["REDIS_URL", "REDIS_HOST", "REDIS_PORT", "REDIS_USERNAME", "REDIS_PASSWORD"];

// ---------------------------------------------------------------------------
// The real src/lib/redis.ts and the real logger in a process of their own.
// Node prints its warning about an address on stderr, where a mocked logger
// sees nothing, and only once in a process, so each address needs a new one.
// ---------------------------------------------------------------------------

const SRC = path.resolve(__dirname, "../..");
const CHILD = `
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
const src = process.argv[1];
registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier.startsWith("@/") ? pathToFileURL(path.join(src, specifier.slice(2) + ".ts")).href : specifier, context),
});
const redis = await import(pathToFileURL(path.join(src, "lib/redis.ts")).href);
const publisher = redis.getRedisPublisher();
const options = publisher?.options;
console.log("RESULT " + JSON.stringify({
  enabled: redis.isRedisEnabled(),
  client: publisher !== null,
  host: options?.host, port: options?.port, username: options?.username, password: options?.password, tls: !!options?.tls,
}));
// Node prints a process warning on a later tick.
await new Promise((resolve) => setTimeout(resolve, 50));
process.exit(0);
`;

interface Started {
  stdout: string;
  stderr: string;
  result: { enabled: boolean; client: boolean; host?: string; port?: number; username?: string; password?: string; tls: boolean };
  logLines: { level: number; module?: string; msg: string }[];
}

function start(variables: Record<string, string>): Promise<Started> {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", NODE_OPTIONS: "" };
  for (const name of REDIS_VARIABLES) env[name] = variables[name] ?? "";
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--experimental-strip-types", "--input-type=module", "-e", CHILD, SRC],
      { env, timeout: 20_000 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(`the child process failed: ${error.message}`));
        const lines = stdout.split("\n").filter(Boolean);
        const result = lines.find((line) => line.startsWith("RESULT "));
        if (!result) return reject(new Error("the child process printed no result"));
        resolve({
          stdout,
          stderr,
          result: JSON.parse(result.slice("RESULT ".length)),
          logLines: lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)),
        });
      },
    );
  });
}

// Node strips the types and offers the resolve hook from 22.15 on.
const canStart = typeof (nodeModule as { registerHooks?: unknown }).registerHooks === "function";

describe.skipIf(!canStart)("start with a Redis address, in a process of its own", () => {
  const HOST = "redis.example:6379";

  it.each([
    ["/", "made-up/pass"],
    ["#", "made-up#pass"],
    ["?", "made-up?pass"],
  ])("prints neither the password nor the address for an unencoded %s in the password", async (_character, password) => {
    const address = `redis://default:${password}@${HOST}`;
    const { stdout, stderr, result, logLines } = await start({ REDIS_URL: address });

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain(password);
      expect(output).not.toContain(address);
      expect(output).not.toContain("made-up");
      expect(output).not.toContain(HOST);
    }
    expect(stderr).not.toContain("DEP0170");

    // One clear error, and no Redis client.
    expect(logLines).toHaveLength(1);
    expect(logLines[0]).toMatchObject({ level: 50, module: "redis" });
    expect(logLines[0].msg).toMatch(/^REDIS_URL is not valid, so Chorus runs without Redis\./);
    expect(logLines[0].msg).toMatch(/Reserved characters in the user name and the password .* must be percent-encoded/);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  // For these, ioredis throws when a client is created, and the error carries the address.
  it.each([
    ["a % in the password that starts no escape", "redis://default:made-up%pass@redis.example:6379"],
    ["a host name that cannot be converted", "redis://default:made-up-pass@xn--a.redis.example:6379"],
  ])("prints neither the password nor the address for %s", async (_what, address) => {
    const { stdout, stderr, result, logLines } = await start({ REDIS_URL: address });

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("made-up");
      expect(output).not.toContain("redis.example");
    }
    expect(logLines).toHaveLength(1);
    expect(logLines[0].msg).toMatch(/^REDIS_URL is not valid, so Chorus runs without Redis\./);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  it("prints neither the password nor the address for a port that is not a number", async () => {
    const { stdout, stderr, result, logLines } = await start({ REDIS_HOST: "redis.example", REDIS_PORT: "63x9", REDIS_PASSWORD: "made-up/pass" });

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("made-up");
      expect(output).not.toContain("redis.example");
    }
    expect(stderr).not.toContain("DEP0170");
    expect(logLines).toHaveLength(1);
    expect(logLines[0].msg).toMatch(/^The Redis address from REDIS_HOST, REDIS_PORT and REDIS_USERNAME is not valid/);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  it.each([
    ["an encoded password", { REDIS_URL: "redis://default:made-up%2Fpa%3Fss%23word@redis.example:6379" },
      { host: "redis.example", port: 6379, username: "default", password: "made-up/pa?ss#word", tls: false }],
    ["no password", { REDIS_URL: "redis://redis.example:6379" },
      { host: "redis.example", port: 6379, tls: false }],
    ["rediss://", { REDIS_URL: "rediss://default:made-up-pass@redis.example:6380" },
      { host: "redis.example", port: 6380, username: "default", password: "made-up-pass", tls: true }],
    ["REDIS_HOST and REDIS_PASSWORD", { REDIS_HOST: "redis.example", REDIS_PASSWORD: "made-up/pa?ss#word" },
      { host: "redis.example", port: 6379, username: "default", password: "made-up/pa?ss#word", tls: true }],
  ])("hands a valid address to the client as before: %s", async (_what, variables, expected) => {
    const { stderr, result, logLines } = await start(variables);

    expect(result).toMatchObject({ enabled: true, client: true, ...expected });
    expect(logLines).toEqual([]);
    expect(stderr).not.toContain("DEP0170");
  }, 30_000);
});

// ---------------------------------------------------------------------------
// In this process, with a mocked logger: what the rest of Chorus sees.
// ---------------------------------------------------------------------------

describe("an address that is not valid, inside Chorus", () => {
  const PASSWORD = "made-up/pass";
  const ADDRESS = `redis://default:${PASSWORD}@redis.example:6379`;
  const state = globalThis as { redisAddressRefused?: boolean; chorusEventBus?: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    state.redisAddressRefused = undefined;
    state.chorusEventBus = undefined;
    for (const name of REDIS_VARIABLES) vi.stubEnv(name, "");
    vi.stubEnv("AUTH_TRUST_PROXY", "false");
  });
  afterEach(() => {
    state.redisAddressRefused = undefined;
    state.chorusEventBus = undefined;
    vi.unstubAllEnvs();
  });

  it("is reported once, however often the module is loaded, and never with the address", async () => {
    vi.stubEnv("REDIS_URL", ADDRESS);

    const first = await import("../redis");
    vi.resetModules();
    const second = await import("../redis");

    expect(second).not.toBe(first);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0][0]).toMatch(/^REDIS_URL is not valid/);
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain("made-up");
    for (const redis of [first, second]) {
      expect(redis.isRedisEnabled()).toBe(false);
      expect(redis.getRedisPublisher()).toBeNull();
      expect(redis.getRedisSubscriber()).toBeNull();
      expect(redis.getRedisGeneral()).toBeNull();
    }
  });

  it("is refused when ioredis cannot create a client from it", async () => {
    vi.stubEnv("REDIS_URL", "redis://default:made-up-pass@xn--a.redis.example:6379");

    const redis = await import("../redis");

    expect(redis.isRedisEnabled()).toBe(false);
    expect(redis.getRedisGeneral()).toBeNull();
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0]).toHaveLength(1);
    expect(mockLogger.error.mock.calls[0][0]).toMatch(/^REDIS_URL is not valid/);
  });

  it("names the other variables when the address comes from them", async () => {
    vi.stubEnv("REDIS_HOST", "redis.example");
    vi.stubEnv("REDIS_PORT", "63x9");
    vi.stubEnv("REDIS_PASSWORD", PASSWORD);

    const redis = await import("../redis");

    expect(redis.isRedisEnabled()).toBe(false);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error.mock.calls[0][0]).toMatch(/^The Redis address from REDIS_HOST, REDIS_PORT and REDIS_USERNAME is not valid/);
  });

  it("leaves the event bus and the sign-in limits working without Redis", async () => {
    vi.stubEnv("REDIS_URL", ADDRESS);

    const { eventBus } = await import("../event-bus");
    const received: unknown[] = [];
    eventBus.on("made-up-event", (data) => received.push(data));
    expect(eventBus.emit("made-up-event", { n: 1 })).toBe(true);
    expect(received).toEqual([{ n: 1 }]);

    const { throttleAuth } = await import("../auth-throttle");
    const request = new NextRequest("http://localhost/api/auth/login");
    expect(await throttleAuth(request, "login", "tenant:made-up-user")).toBeNull();
    // Only the address error: nothing went wrong after it.
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
  });

  it("says nothing for a valid address or for none", async () => {
    await import("../redis");
    vi.resetModules();
    vi.stubEnv("REDIS_URL", "redis://default:made-up-pass@redis.example:6379");
    const redis = await import("../redis");

    expect(redis.isRedisEnabled()).toBe(true);
    expect(mockLogger.error).not.toHaveBeenCalled();
  });
});
