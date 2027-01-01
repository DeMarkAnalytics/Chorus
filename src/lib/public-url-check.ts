/**
 * Startup check of NEXTAUTH_URL, the address that people use to open Chorus.
 *
 * The routes that compare a request's Origin with it, the links in messages and the
 * pictures of agents use the value only when it is a full http or https address. They
 * drop a value such as `chorus.example.com` without a word: the routes fall back to the
 * request's own address, which is wrong behind a proxy that does not pass the protocol
 * on, and messages get no links. This check says so once in the log when the server starts.
 *
 * It only logs. It never throws, never changes the value and never guesses the
 * missing part. The value is left out of the log: it is free text from a settings file.
 */
import logger from "@/lib/logger";
import { httpOrigin } from "@/lib/chorus-link";

export const UNUSABLE_NEXTAUTH_URL_MESSAGE =
  "NEXTAUTH_URL must be a full address that begins with http:// or https://, for example https://chorus.example.com. " +
  "Chorus cannot use the value that is set now. Correct it and restart Chorus.";

/** True when NEXTAUTH_URL is set and is not an http or https address. Unset and empty are fine: the defaults apply. */
export function isUnusableNextAuthUrl(value: string | undefined): boolean {
  return Boolean(value) && httpOrigin(value) === undefined;
}

/** Log one error when NEXTAUTH_URL is set to a value that Chorus cannot use. */
export function warnOnUnusableNextAuthUrl(): void {
  try {
    if (!isUnusableNextAuthUrl(process.env.NEXTAUTH_URL)) return;
    logger.child({ module: "config" }).error({ reason: "nextauth_url_not_http" }, UNUSABLE_NEXTAUTH_URL_MESSAGE);
  } catch {
    // A logging failure must never prevent startup.
  }
}
