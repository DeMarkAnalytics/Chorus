// DeMark fork: our CLI is not on npm. It ships as a tarball on each fork GitHub release.
// `@chorus-aidlc/chorus` on npm is upstream's build and must not be offered to users here.
// src/__tests__/fork-install-sources.test.ts keeps this equal to the root package.json version.
export const FORK_CLI_VERSION = "0.25.0-demark.10";

export const FORK_CLI_INSTALL_COMMAND = `npm install -g https://github.com/DeMarkAnalytics/chorus/releases/download/v${FORK_CLI_VERSION}/chorus-aidlc-chorus-${FORK_CLI_VERSION}.tgz`;
