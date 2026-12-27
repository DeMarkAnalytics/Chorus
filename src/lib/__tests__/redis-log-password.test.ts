import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer, type Server, type Socket } from "net";
import pino from "pino";

// Real ioredis and a real pino logger against a TCP peer that refuses the
// sign-in the way Redis does. The assertions read the JSON lines the logger
// wrote, so they see what an operator would see in the log.

// Made up. The characters make the plain form and the form inside the address differ.
const PASSWORD = "made-up pass/word@1";
const PASSWORD_IN_ADDRESS = encodeURIComponent(PASSWORD);
const WRONGPASS = "WRONGPASS invalid username-password pair or user is disabled.";

const { lines } = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/logger", () => ({
  default: pino({ level: "debug", base: { service: "chorus" } }, { write: (line: string) => void lines.push(line) }),
}));

interface LogLine {
  module?: string;
  name?: string;
  msg: string;
  err?: { type?: string; message?: string; stack?: string; code?: string; command?: unknown };
}

const logged = (): LogLine[] => lines.map((line) => JSON.parse(line));
const redisErrors = (name: string) => logged().filter((l) => l.msg === "Redis error" && l.name === name);

let server: Server | undefined;
const sockets = new Set<Socket>();
let authAttempts = 0;

/** A peer that answers AUTH like a Redis that does not know the password. */
async function startRefusingRedis(): Promise<number> {
  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("data", (chunk) => {
      for (const command of chunk.toString().split(/(?=\*\d+\r\n)/)) {
        const name = command.split("\r\n")[2]?.toLowerCase();
        if (name === "auth") {
          authAttempts++;
          socket.write(`-${WRONGPASS}\r\n`);
        } else {
          socket.write("-NOAUTH Authentication required.\r\n");
        }
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

beforeEach(() => {
  lines.length = 0;
  authAttempts = 0;
  vi.resetModules();
});

afterEach(async () => {
  const g = globalThis as {
    chorusEventBus?: { disconnect(): Promise<void> };
    redisGeneral?: { disconnect(): void };
  };
  await g.chorusEventBus?.disconnect();
  g.chorusEventBus = undefined;
  g.redisGeneral?.disconnect();
  g.redisGeneral = undefined;
  for (const socket of sockets) socket.destroy();
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
  vi.unstubAllEnvs();
});

it("keeps a refused Redis password out of every log line", async () => {
  const port = await startRefusingRedis();
  vi.stubEnv("REDIS_URL", `redis://default:${PASSWORD_IN_ADDRESS}@127.0.0.1:${port}`);

  // The event bus connects its two clients on import; the sign-in limits use the third.
  await import("../event-bus");
  const { getRedisGeneral } = await import("../redis");
  getRedisGeneral();

  await vi.waitFor(() => {
    for (const name of ["pub", "sub", "general"]) expect(redisErrors(name).length).toBeGreaterThan(0);
    expect(logged().some((l) => l.msg === "Redis subscription failed, falling back to memory")).toBe(true);
  }, { timeout: 5_000 });

  // The peer did receive the password, so the lines below come from a refused sign-in.
  expect(authAttempts).toBeGreaterThanOrEqual(3);
  for (const line of lines) {
    expect(line).not.toContain(PASSWORD);
    expect(line).not.toContain(PASSWORD_IN_ADDRESS);
  }

  // What helps a person is still there: the client, the message with Redis's
  // error code, and the command that was refused.
  for (const name of ["pub", "sub", "general"]) {
    const [line] = redisErrors(name);
    expect(line.module).toBe("redis");
    expect(line.err).toMatchObject({ type: "ReplyError", message: WRONGPASS, command: { name: "auth" } });
    expect(line.err?.stack).toContain(`ReplyError: ${WRONGPASS}`);
  }
  const subscription = logged().find((l) => l.msg === "Redis subscription failed, falling back to memory");
  expect(subscription?.module).toBe("event-bus");
  expect(subscription?.err).toMatchObject({ type: "ReplyError", message: WRONGPASS, command: { name: "auth" } });
}, 10_000);

it("keeps the error code of a connection that is refused", async () => {
  // A port nothing listens on: take one from the system and give it back.
  const port = await startRefusingRedis();
  await new Promise((resolve) => server!.close(resolve));
  server = undefined;
  vi.stubEnv("REDIS_URL", `redis://default:${PASSWORD_IN_ADDRESS}@127.0.0.1:${port}`);

  const { getRedisGeneral } = await import("../redis");
  getRedisGeneral();

  await vi.waitFor(() => expect(redisErrors("general").length).toBeGreaterThan(0), { timeout: 5_000 });
  const [line] = redisErrors("general");
  expect(line.err).toMatchObject({
    type: "Error",
    message: `connect ECONNREFUSED 127.0.0.1:${port}`,
    code: "ECONNREFUSED",
    syscall: "connect",
    address: "127.0.0.1",
    port,
  });
  for (const written of lines) {
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(PASSWORD_IN_ADDRESS);
  }
}, 10_000);
