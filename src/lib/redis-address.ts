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

/**
 * The caller trims the address first: the old parser and the standard one do not
 * agree on what counts as space at the ends.
 */
export function isUsableRedisAddress(address: string): boolean {
  // Space at the ends, or a control character anywhere: the two parsers read these differently.
  if (address !== address.trim() || /[\0-\x1f\x7f]/.test(address)) return false;
  // A path to a socket: there is no host part to misread. Not "//" and not "/\", which
  // the old parser reads as "//": both start a host part.
  if (/^\/(?![/\\])/.test(address)) return true;
  // The old parser reads a "\" before the query as a "/".
  if (address.split("?", 1)[0].includes("\\")) return false;
  // The one scheme after which the old parser reads no host part: the sign-in would end up in a path.
  if (/^javascript:/i.test(address)) return false;

  // What the old parser takes for a scheme. It may start with a digit or a sign, which the
  // standard parser does not take, so the scheme is cut off here and "redis:" stands in for it.
  const scheme = /^[a-z0-9.+-]+:/i.exec(address)?.[0] ?? "";
  const afterScheme = address.slice(scheme.length);
  // Without "//", ioredis puts it in front of the whole text and reads that as host and port.
  const fromHost = afterScheme.startsWith("//") ? afterScheme.slice(2) : address;
  // An empty host works: Node connects it to localhost. The standard parser refuses one,
  // so a name stands in for it.
  const withHost = fromHost.replace(/^([^/?#]*@)?(?=(?::[^/?#@]*)?(?:[/?#]|$))/, "$1localhost");

  let url: URL;
  try {
    url = new URL(`redis://${withHost}`);
  } catch {
    // The standard parser refuses what the old one guesses at, such as a port that is not a number.
    return false;
  }
  // When the part of the password before a "/", "#" or "?" is empty or a number, the host part
  // still parses. The rest of the password and the real host are then in the path, the fragment
  // or the name of an option, and none of these holds an "@" in a Redis address. The value of
  // an option may hold one, so a "?" that is followed by a "=" cannot be told apart this way.
  return (
    !url.pathname.includes("@") &&
    !url.hash.includes("@") &&
    ![...url.searchParams.keys()].some((name) => name.includes("@"))
  );
}
