// src/lib/redis-error.ts
// What may be logged from an error of the Redis client.
//
// ioredis attaches the command that failed to a reply error (`err.command`, with
// its arguments), and the logger prints every property of an error. When Redis
// refuses the sign-in, that command is AUTH and its arguments are the user name
// and the password. Every place that logs an error of the Redis client passes it
// through `redisErrorForLog` first: only the fields listed here are kept, and of
// the command only its name.

const KEPT_FIELDS = ["message", "stack", "code", "errno", "syscall", "address", "port", "hostname"] as const;

export function redisErrorForLog(err: unknown): unknown {
  return copyForLog(err, new WeakSet());
}

function copyForLog(err: unknown, seen: WeakSet<object>): unknown {
  // A value that is not an object has no fields to hide.
  if (typeof err !== "object" || err === null) return err;
  if (seen.has(err)) return undefined;
  seen.add(err);

  // The same prototype, so the logger still prints the error's own type (ReplyError, ...).
  const copy: object = Object.create(Object.getPrototypeOf(err));
  // This runs inside an "error" handler, so it must not throw: fields are read through
  // `read` and written with defineProperty, which no getter or setter can break. A field
  // stays as visible as it was (an Error hides its message, stack, errors and cause from
  // enumeration), so the copy prints like the original.
  const keep = (field: string, value: unknown) =>
    Object.defineProperty(copy, field, {
      value,
      enumerable: Object.getOwnPropertyDescriptor(err, field)?.enumerable ?? true,
      writable: true,
      configurable: true,
    });

  for (const field of KEPT_FIELDS) {
    const value = read(err, field);
    if (typeof value === "string" || typeof value === "number") keep(field, value);
  }
  const commandName = read(read(err, "command"), "name");
  if (typeof commandName === "string") keep("command", { name: commandName });
  // A connect that tried several addresses reports one error for each.
  const errors = read(err, "errors");
  if (Array.isArray(errors)) keep("errors", errors.map((inner) => copyForLog(inner, seen)));
  const cause = read(err, "cause");
  if (cause !== undefined) keep("cause", copyForLog(cause, seen));
  return copy;
}

/** A field of `source`, or undefined when there is none or its getter throws. */
function read(source: unknown, field: string): unknown {
  if (typeof source !== "object" || source === null) return undefined;
  try {
    return (source as Record<string, unknown>)[field];
  } catch {
    return undefined;
  }
}
