/** Origin of an http(s) address, or undefined when it is missing, invalid or another scheme. */
export function httpOrigin(value: string | undefined): string | undefined {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The path, query and hash of a link to this Chorus server, or null for any other address.
 * `currentUrl` is the full page address, so `#notes` and `?panel=` resolve against the page.
 */
export function chorusPath(
  href: string | undefined,
  { currentUrl, publicOrigin }: { currentUrl: string; publicOrigin?: string },
): string | null {
  if (!href?.trim()) return null;
  let url: URL;
  let current: URL;
  try {
    current = new URL(currentUrl);
    url = new URL(href, current);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.origin !== current.origin && url.origin !== httpOrigin(publicOrigin)) return null;
  // A path that starts with "//" would be read as another host once the origin is dropped.
  if (url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}

/** False for API routes and static files, which the app router cannot open. */
export function isAppPage(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0];
  return !/^\/(?:api|_next)(?:\/|$)/.test(pathname) && !/\.[^/]+$/.test(pathname);
}
