// cli/fork-release.mjs
// DeMark fork: the CLI is a tarball on each GitHub release, never on npm. See docs/PUBLISHING.md.

import { readFileSync } from "node:fs";

const publishing = JSON.parse(readFileSync(new URL("../config/publishing.json", import.meta.url), "utf8"));

/** npm names of the CLI (`cli`) and the plugins (`openclaw`, `dsh`, `pi`). */
export const PACKAGES = Object.freeze(publishing.packages);
/** `owner/repo` that holds the plugin catalogs and the Hermes plugin. */
export const PLUGIN_SOURCE = publishing.pluginSource;
/** The releases page that a tarball address belongs to. */
export const releasesPage = (installSource) => installSource.replace(/\/download\/.*$/, "");
/** Page with the CLI tarballs: the releases of the repository in `installSource`. */
export const FORK_RELEASES_URL = releasesPage(publishing.installSource);

/** True for a fork build's version, e.g. `0.25.0-demark.4`. */
export function isForkVersion(version) {
  return /^\d+\.\d+\.\d+-demark\.\d+$/.test(String(version ?? ""));
}
