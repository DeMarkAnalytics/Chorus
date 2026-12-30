import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import * as nodeModule from "node:module";
import path from "node:path";
import { NextRequest } from "next/server";
import { PRODUCT_NAME } from "@/lib/brand";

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
// For the test of the last guard: a check that lets every address through.
const noCheck = "data:text/javascript,export const isUsableRedisAddress = () => true;";
registerHooks({
  resolve: (specifier, context, next) => {
    if (process.env.TEST_WITHOUT_ADDRESS_CHECK === "1" && specifier === "@/lib/redis-address") return next(noCheck, context);
    return next(specifier.startsWith("@/") ? pathToFileURL(path.join(src, specifier.slice(2) + ".ts")).href : specifier, context);
  },
  // The bundler loads JSON without the attribute that Node asks for.
  load: (url, context, next) => next(url, url.endsWith(".json") ? { ...context, importAttributes: { type: "json" } } : context),
});
const redis = await import(pathToFileURL(path.join(src, "lib/redis.ts")).href);
// A second copy of the module in the same process, as a hot reload or a second bundle gives.
const again = await import(pathToFileURL(path.join(src, "lib/redis.ts")).href + "?again");
const publisher = redis.getRedisPublisher();
const options = publisher?.options;
console.log("RESULT " + JSON.stringify({
  enabled: redis.isRedisEnabled(),
  enabledAgain: again.isRedisEnabled(),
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
  result: { enabled: boolean; enabledAgain: boolean; client: boolean; host?: string; port?: number; username?: string; password?: string; tls: boolean };
  logLines: { level: number; module?: string; msg: string }[];
}

function start(variables: Record<string, string>, withoutAddressCheck = false, nodeFlags: string[] = []): Promise<Started> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    NODE_OPTIONS: "",
    TEST_WITHOUT_ADDRESS_CHECK: withoutAddressCheck ? "1" : "",
  };
  for (const name of REDIS_VARIABLES) env[name] = variables[name] ?? "";
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [...nodeFlags, "--experimental-strip-types", "--input-type=module", "-e", CHILD, SRC],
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
    expect(logLines[0].msg).toContain(`REDIS_URL is not valid, so ${PRODUCT_NAME} runs without Redis.`);
    expect(logLines[0].msg).toMatch(/Reserved characters in the user name and the password .* must be percent-encoded/);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  // For these, ioredis throws when a client is created. For the host name, the error carries the address.
  it.each([
    ["a % in the password that starts no escape", "redis://default:made-up%pass@redis.example:6379"],
    // A full-width "/" in the host name: converted, it is a reserved character.
    ["a host name that cannot be converted", "redis://default:made-up-pass@redis\uff0fexample:6379"],
  ])("prints neither the password nor the address for %s", async (_what, address) => {
    const { stdout, stderr, result, logLines } = await start({ REDIS_URL: address });

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("made-up");
      expect(output).not.toContain("example");
    }
    expect(logLines).toHaveLength(1);
    expect(logLines[0].msg).toContain(`REDIS_URL is not valid, so ${PRODUCT_NAME} runs without Redis.`);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  it("prints neither the password nor the address for a scheme that starts with a sign", async () => {
    const { stdout, stderr, result, logLines } = await start({ REDIS_URL: ".redis://default:made-up?pass@redis.example:6379" });

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("made-up");
      expect(output).not.toContain("redis.example");
    }
    expect(logLines).toHaveLength(1);
    expect(result).toMatchObject({ enabled: false, client: false });
  }, 30_000);

  // The last guard on its own: the check is replaced by one that lets everything through,
  // so the address reaches ioredis and Node raises its warning.
  it.each([
    ["/", "made-up/pass"],
    ["#", "made-up#pass"],
    ["?", "made-up?pass"],
  ])("takes the warning of Node instead of printing it, should the check miss an unencoded %s", async (_character, password) => {
    const { stdout, stderr, result, logLines } = await start({ REDIS_URL: `redis://default:${password}@redis.example:6379` }, true);

    for (const output of [stdout, stderr]) {
      expect(output).not.toContain("made-up");
      expect(output).not.toContain("redis.example");
    }
    expect(stderr).not.toContain("DEP0170");
    expect(logLines).toHaveLength(1);
    expect(logLines[0].msg).toContain(`REDIS_URL is not valid, so ${PRODUCT_NAME} runs without Redis.`);
    // Node raises its warning once in a process, so the second copy of the module cannot
    // find the address out again: it has to keep the refusal of the first.
    expect(result).toMatchObject({ enabled: false, enabledAgain: false, client: false });
  }, 30_000);

  // Node has a second warning for the old parser (DEP0169), which says nothing about the address.
  // This flag makes Node 22 raise it; later versions raise it without a flag for a bundled ioredis.
  it("does not take another warning of Node for a broken address", async () => {
    const flags = ["--pending-deprecation"];
    const valid = await start({ REDIS_URL: "redis://default:made-up-pass@redis.example:6380" }, false, flags);
    expect(valid.result).toMatchObject({ enabled: true, enabledAgain: true, client: true, host: "redis.example", port: 6380 });
    expect(valid.logLines).toEqual([]);
    expect(valid.stderr).not.toContain("made-up");

    // And the address warning is still taken when both are raised.
    const broken = await start({ REDIS_URL: "redis://default:made-up/pass@redis.example:6379" }, true, flags);
    expect(broken.result).toMatchObject({ enabled: false, enabledAgain: false, client: false });
    expect(broken.logLines).toHaveLength(1);
    for (const output of [broken.stdout, broken.stderr]) expect(output).not.toContain("made-up");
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
    ["no host, which Node connects to localhost", { REDIS_URL: "redis://default:made-up-pass@:6380" },
      { host: "", port: 6380, username: "default", password: "made-up-pass", tls: false }],
  ])("hands a valid address to the client as before: %s", async (_what, variables, expected) => {
    const { stderr, result, logLines } = await start(variables);

    expect(result).toMatchObject({ enabled: true, client: true, ...expected });
    expect(logLines).toEqual([]);
    expect(stderr).not.toContain("DEP0170");
  }, 30_000);

  // New with the check: the text is trimmed before the check and before ioredis. Untrimmed,
  // Node prints the address for the wide space, and the port after REDIS_HOST with a line end is lost.
  it.each([
    ["the address, a wide space among it", { REDIS_URL: " redis://default:made-up-pass@redis.example:6380\u3000\n" },
      { host: "redis.example", port: 6380, username: "default", password: "made-up-pass", tls: false }],
    ["REDIS_HOST and REDIS_PORT", { REDIS_HOST: "redis.example\n", REDIS_PORT: " 6380 ", REDIS_PASSWORD: "made-up-pass" },
      { host: "redis.example", port: 6380, username: "default", password: "made-up-pass", tls: true }],
  ])("removes space around %s", async (_what, variables, expected) => {
    const { stdout, stderr, result, logLines } = await start(variables);

    expect(result).toMatchObject({ enabled: true, client: true, ...expected });
    expect(logLines).toEqual([]);
    expect(stderr).not.toContain("DEP0170");
    expect(stderr).not.toContain("made-up");
    expect(stdout.replace(/^RESULT .*$/m, "")).not.toContain("made-up");
  }, 30_000);
});

// ---------------------------------------------------------------------------
// In this process, with a mocked logger: what the rest of Chorus sees.
// ---------------------------------------------------------------------------

describe("an address that is not valid, inside Chorus", () => {
  const PASSWORD = "made-up/pass";
  const ADDRESS = `redis://default:${PASSWORD}@redis.example:6379`;
  const state = globalThis as { redisAddressRefused?: string; chorusEventBus?: unknown };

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
    vi.stubEnv("REDIS_URL", "redis://default:made-up-pass@redis\uff0fexample:6379");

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
