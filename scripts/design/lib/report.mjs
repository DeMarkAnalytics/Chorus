// What the commands say when something goes wrong. No OpenPencil here, so it loads without `npm ci`.
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../../", import.meta.url));

/** A file as the repo names it, or its whole path when it is outside the repo. */
export function shown(path) {
  const inRepo = relative(repo, path);
  // On Windows the way to another drive is an absolute path, not one with "..".
  return inRepo.startsWith("..") || isAbsolute(inRepo) ? path : inRepo;
}

/** An error and everything that caused it. A connection tried on several addresses fails with one error for each. */
export function* causes(error) {
  for (let e = error; e instanceof Error; e = e.cause) {
    yield e;
    for (const one of Array.isArray(e.errors) ? e.errors : []) yield* causes(one);
  }
}

/** An error with what caused it: the OpenPencil client reports that a connection failed, and only the cause says why. */
export function reasons(error) {
  const messages = [...causes(error)].map((e) => e.message);
  return [...new Set(messages.filter(Boolean))].join(": ");
}
