const UNSAFE_URL = /[\s"'`$\\;|&<>(){}*!^]/;

// Allowlist on the normalised href: URL parsing maps fullwidth characters (e.g. U+FF1B) to ASCII shell metacharacters.
const SAFE_HREF = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~%/-]*)?$/;

// Admin-supplied URLs end up in copy-paste shell lines, so accept only a plain http(s) URL without credentials or query.
export function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || UNSAFE_URL.test(value)) return null;
  try {
    const url = new URL(value);
    const href = url.href.replace(/\/+$/, "");
    return SAFE_HREF.test(href) && !url.username && !url.password ? href : null;
  } catch {
    return null;
  }
}
