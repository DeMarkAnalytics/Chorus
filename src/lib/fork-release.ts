import publishing from "../../config/publishing.json";

// DeMark fork: our CLI is a tarball on each release. The npm package of that name is upstream's
// build and must not be offered here. fork-install-sources.test.ts checks this version.
export const FORK_CLI_VERSION = "0.25.0-demark.9";

export const FORK_CLI_INSTALL_COMMAND = `npm install -g ${publishing.installSource.replaceAll("{version}", FORK_CLI_VERSION)}`;

export const SOURCE_CODE_URL = `https://github.com/${publishing.repository}`;
export const SOURCE_DOCS_URL = `${SOURCE_CODE_URL}/blob/${publishing.defaultBranch}/docs`;

export const PLUGIN_PACKAGES = publishing.packages;
