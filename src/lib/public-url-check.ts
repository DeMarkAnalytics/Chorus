/**
 * Startup check of NEXTAUTH_URL, the address that people use to open Chorus.
 *
 * The setting must be a full address that begins with http:// or https://. The routes
 * that compare a request's Origin with it, the links in messages and the pictures of
 * agents drop a value such as `chorus.example.com` without a word: the routes fall back
 * to the request's own address, which is wrong behind a proxy that does not pass the
 * protocol on, and messages get no links. This check says once in the log, when the
 * server starts, that the value is not such an address.
 *
 * It only logs. It never throws, never changes the value and never guesses the
 * missing part. The value is left out of the log: it is free text from a settings file.
 */
import logger from "@/lib/logger";
import { PRODUCT_NAME } from "@/lib/brand";
import { httpOrigin } from "@/lib/chorus-link";

export const MALFORMED_NEXTAUTH_URL_MESSAGE =
  "NEXTAUTH_URL must be a full address that begins with http:// or https://, for example https://chorus.example.com. " +
  `The value that is set now is not such an address. Correct it and restart ${PRODUCT_NAME}.`;

/**
 * True when NEXTAUTH_URL is set and is not a full address that begins with http:// or https://.
 * Unset and empty are fine: the defaults apply.
 *
 * The beginning is tested as written, because the URL parser repairs `https:chorus.example.com`
 * and `https:/chorus.example.com`. Chorus can use those today, but they break the setting's rule,
 * so they are reported too. Spaces around the value are allowed, as the parser allows them.
 */
export function isMalformedNextAuthUrl(value: string | undefined): boolean {
  if (!value) return false;
  return !/^https?:\/\//i.test(value.trim()) || httpOrigin(value) === undefined;
}

/** Log one error when NEXTAUTH_URL is set to a value that breaks the rule above. */
export function warnOnMalformedNextAuthUrl(): void {
  try {
    if (!isMalformedNextAuthUrl(process.env.NEXTAUTH_URL)) return;
    logger.child({ module: "config" }).error({ reason: "nextauth_url_not_http" }, MALFORMED_NEXTAUTH_URL_MESSAGE);
  } catch {
    // A logging failure must never prevent startup.
  }
}
