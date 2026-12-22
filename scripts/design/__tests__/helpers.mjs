import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const fixture = (name) => fileURLToPath(new URL(`../__fixtures__/${name}`, import.meta.url));

const installed = existsSync(new URL("../node_modules/@open-pencil/core", import.meta.url));

/** Without `npm ci` in scripts/design these tests are skipped, except in CI, where they fail. */
export const skipWithoutOpenPencil = !installed && !process.env.CI;
