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

  const source = err as Record<string, unknown>;
  // The same prototype, so the logger still prints the error's own type (ReplyError, ...).
  const copy: object = Object.create(Object.getPrototypeOf(err));
  // defineProperty, not assignment: a getter on the prototype must not make this throw
  // inside an "error" handler. A field stays as visible as it was (an Error hides its
  // message, stack, errors and cause from enumeration), so the copy prints like the original.
  const keep = (field: string, value: unknown) =>
    Object.defineProperty(copy, field, {
      value,
      enumerable: Object.getOwnPropertyDescriptor(err, field)?.enumerable ?? true,
      writable: true,
      configurable: true,
    });

  for (const field of KEPT_FIELDS) {
    const value = source[field];
    if (typeof value === "string" || typeof value === "number") keep(field, value);
  }
  const command = source.command as { name?: unknown } | null | undefined;
  if (typeof command?.name === "string") keep("command", { name: command.name });
  // A connect that tried several addresses reports one error for each.
  if (Array.isArray(source.errors)) keep("errors", source.errors.map((inner) => copyForLog(inner, seen)));
  if (source.cause !== undefined) keep("cause", copyForLog(source.cause, seen));
  return copy;
}
