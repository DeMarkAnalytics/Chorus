// cli/fork-release.mjs
// DeMark fork: where this build of the CLI and its plugins comes from. The fork ships its CLI as
// a tarball on each GitHub release, never through npm (`@chorus-aidlc/chorus` there is upstream's).

export const FORK_REPO = "DeMarkAnalytics/chorus";
export const FORK_RELEASES_URL = `https://github.com/${FORK_REPO}/releases`;

/** True for a fork build's version, e.g. `0.25.0-demark.4`. */
export function isForkVersion(version) {
  return /^\d+\.\d+\.\d+-demark\.\d+$/.test(String(version ?? ""));
}
