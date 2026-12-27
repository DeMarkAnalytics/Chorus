import { describe, expect, it } from "vitest";
import pino from "pino";
import { redisErrorForLog } from "../redis-error";

// Made up.
const PASSWORD = "made-up pass/word@1";

class ReplyError extends Error {
  get name() {
    return this.constructor.name;
  }
}

/** A reply error the way ioredis hands it over: with the command that failed. */
function refusedSignIn(): Error {
  return Object.assign(new ReplyError("WRONGPASS invalid username-password pair or user is disabled."), {
    command: { name: "auth", args: ["default", PASSWORD] },
  });
}

/** The line pino writes for `{ err }`, parsed. */
function logLine(err: unknown): { text: string; err: Record<string, unknown> } {
  let text = "";
  pino({ base: null }, { write: (line: string) => void (text += line) }).error({ err }, "Redis error");
  return { text, err: JSON.parse(text).err };
}

describe("redisErrorForLog", () => {
  it("drops the arguments of the failed command and keeps its name", () => {
    const { text, err } = logLine(redisErrorForLog(refusedSignIn()));
    expect(text).not.toContain(PASSWORD);
    expect(err.command).toEqual({ name: "auth" });
  });

  it("keeps the type, the message and the stack", () => {
    const original = refusedSignIn();
    const { err } = logLine(redisErrorForLog(original));
    expect(err.type).toBe("ReplyError");
    expect(err.message).toBe(original.message);
    expect(err.stack).toBe(original.stack);
  });

  it("keeps the fields of a connection error", () => {
    const original = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6379"), {
      errno: -111,
      code: "ECONNREFUSED",
      syscall: "connect",
      address: "127.0.0.1",
      port: 6379,
    });
    expect(logLine(redisErrorForLog(original)).err).toMatchObject({
      type: "Error",
      message: "connect ECONNREFUSED 127.0.0.1:6379",
      errno: -111,
      code: "ECONNREFUSED",
      syscall: "connect",
      address: "127.0.0.1",
      port: 6379,
    });
    const lookup = Object.assign(new Error("getaddrinfo ENOTFOUND redis.invalid"), { code: "ENOTFOUND", hostname: "redis.invalid" });
    expect(logLine(redisErrorForLog(lookup)).err).toMatchObject({ code: "ENOTFOUND", hostname: "redis.invalid" });
  });

  it("drops every field it does not know, and a known field that is not text or a number", () => {
    const original = Object.assign(new Error("boom"), {
      options: { password: PASSWORD },
      previousErrors: [refusedSignIn()],
      code: { password: PASSWORD },
    });
    const { text, err } = logLine(redisErrorForLog(original));
    expect(text).not.toContain(PASSWORD);
    expect(Object.keys(err).sort()).toEqual(["message", "stack", "type"]);
  });

  it("cleans the errors inside an error that covers several addresses", () => {
    const original = Object.assign(new AggregateError([refusedSignIn(), new Error("connect ECONNREFUSED ::1:6379")], ""), {
      code: "ECONNREFUSED",
    });
    const { text, err } = logLine(redisErrorForLog(original));
    expect(text).not.toContain(PASSWORD);
    expect(err.type).toBe("AggregateError");
    expect(err.code).toBe("ECONNREFUSED");
    expect(err.aggregateErrors).toMatchObject([
      { type: "ReplyError", command: { name: "auth" } },
      { type: "Error", message: "connect ECONNREFUSED ::1:6379" },
    ]);
    // As for the original, the logger prints the inner errors once.
    expect(err).not.toHaveProperty("errors");
  });

  it("prints like the original error, apart from what it drops", () => {
    const original = refusedSignIn();
    const expected = logLine(original).err;
    expected.command = { name: "auth" };
    expect(logLine(redisErrorForLog(original)).err).toEqual(expected);
  });

  it("cleans the cause of an error", () => {
    const original = new Error("Redis is not usable", { cause: refusedSignIn() });
    const { text, err } = logLine(redisErrorForLog(original));
    expect(text).not.toContain(PASSWORD);
    // The logger joins the message of an error with the messages of its causes.
    expect(err.message).toBe("Redis is not usable: WRONGPASS invalid username-password pair or user is disabled.");
  });

  it("ends on an error that names itself as its cause", () => {
    const original: Error & { cause?: unknown } = refusedSignIn();
    original.cause = original;
    const { text, err } = logLine(redisErrorForLog(original));
    expect(text).not.toContain(PASSWORD);
    expect(err.type).toBe("ReplyError");
  });

  it("does not throw when the prototype has a getter for a kept field", () => {
    class WithGetter extends Error {
      get code() {
        return "FROM_GETTER";
      }
    }
    const { err } = logLine(redisErrorForLog(new WithGetter("boom")));
    expect(err).toMatchObject({ type: "WithGetter", message: "boom", code: "FROM_GETTER" });
  });

  it("leaves out a field whose getter throws, and keeps the rest", () => {
    const broken = () => {
      throw new Error("getter failed");
    };
    const original = Object.assign(new Error("boom"), { errno: -111 });
    for (const field of ["code", "command", "errors", "cause"]) Object.defineProperty(original, field, { get: broken, enumerable: true });
    expect(redisErrorForLog(original)).toMatchObject({ message: "boom", errno: -111 });
    expect(Object.keys(redisErrorForLog(original) as object)).toEqual(["errno"]);

    const brokenName = Object.assign(new Error("boom"), { command: Object.defineProperty({}, "name", { get: broken }) });
    expect(redisErrorForLog(brokenName)).not.toHaveProperty("command");
  });

  it("returns a value that is not an object as it is", () => {
    expect(redisErrorForLog("Connection is closed.")).toBe("Connection is closed.");
    expect(redisErrorForLog(undefined)).toBeUndefined();
    expect(redisErrorForLog(null)).toBeNull();
  });

  it("cleans an object that is not an Error", () => {
    const cleaned = redisErrorForLog({ message: "boom", command: { name: "auth", args: ["default", PASSWORD] }, secret: PASSWORD });
    expect(cleaned).toEqual({ message: "boom", command: { name: "auth" } });
  });

  it("drops a command without a name", () => {
    expect(redisErrorForLog({ message: "boom", command: { args: [PASSWORD] } })).toEqual({ message: "boom" });
    expect(redisErrorForLog({ message: "boom", command: null })).toEqual({ message: "boom" });
  });
});
