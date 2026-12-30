import { PRODUCT_NAME } from "@/lib/brand";

/** Stands for the product name in `messages/`. The message format gives none of its characters a meaning. */
export const PRODUCT_NAME_MARKER = "%PRODUCT%";

const named = new WeakMap<object, unknown>();

/** The messages with the product name in place of the marker. Whoever loads a file from `messages/` calls this. */
export function withProductName<T>(messages: T): T {
  if (typeof messages === "string") return messages.replaceAll(PRODUCT_NAME_MARKER, () => PRODUCT_NAME) as T;
  if (typeof messages !== "object" || messages === null) return messages;
  // A loaded file stays the same object, so each file is worked through once and not on every request.
  if (!named.has(messages)) {
    named.set(messages, Object.fromEntries(Object.entries(messages).map(([key, value]) => [key, withProductName(value)])));
  }
  return named.get(messages) as T;
}
