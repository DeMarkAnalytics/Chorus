// src/lib/redis-address.ts
// Can this address go to ioredis?
//
// ioredis reads an address with Node's old `url.parse`. That parser does not refuse
// an address it cannot read cleanly: it guesses, and for a port that is not a number
// Node prints a warning that repeats the whole address, password included. A password
// with an unencoded "/", "?" or "#" ends there, because the host part stops at that
// character and the rest of the password is taken for the port. src/lib/redis.ts asks
// here first and gives ioredis only an address that passes.
//
// This covers what the old parser misreads without an error. What makes it throw
// is caught in src/lib/redis.ts, which can only be tried once this check has passed.

// Only gives an address without a scheme something to resolve against.
const BASE = "redis://base";

export function isUsableRedisAddress(address: string): boolean {
  const text = address.trim();
  // A path to a socket: there is no host part to misread. Not "//" and not "/\", which
  // the old parser reads as "//": both start a host part.
  if (/^\/(?![/\\])/.test(text)) return true;
  // The old parser reads a "\" before the query as a "/".
  if (text.split("?", 1)[0].includes("\\")) return false;

  const scheme = /^[a-z0-9.+-]+:/i.exec(text)?.[0] ?? "";
  const namesHost = text.startsWith("//", scheme.length);

  let url: URL;
  try {
    // Without "//", ioredis puts it in front and reads the text as host and port.
    url = new URL(namesHost ? text : `//${text}`, BASE);
  } catch {
    // The standard parser refuses what the old one guesses at, such as a port that is not a number.
    return false;
  }
  // When the part of the password before the "/" or "#" is empty or a number, the host part
  // still parses. The rest of the password and the real host are then in the path or the
  // fragment, which never hold an "@" in a Redis address. A "?" cannot be told apart this
  // way: an option value may hold an "@".
  return !url.pathname.includes("@") && !url.hash.includes("@");
}
