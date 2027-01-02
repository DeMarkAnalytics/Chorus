#!/usr/bin/env node
// Writes the values of config/publishing.json into the texts that cannot read it (docs/PUBLISHING.md).
// With --check it writes nothing and exits 1 when a text differs.

import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releasesPage } from "../../cli/fork-release.mjs";
import { expectedPackages } from "../coordinated-npm-release/lib.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const PACKAGE_FILES = Object.fromEntries(
  expectedPackages.map(([directory, key]) => [key, posix.join(directory, "package.json")]),
);

const HERMES_STEPS = [
  "docs/CONNECT_HERMES.md",
  "docs/CONNECT_HERMES.zh.md",
  "packages/chorus-hermes/README.md",
  "packages/chorus-hermes/chorus/skills/chorus/SKILL.md",
];

// Records of the past, tests, which state what they expect themselves, and the brand's links, which a test compares.
const SKIPPED = new RegExp(
  [
    "^(CHANGELOG\\.md|pnpm-lock\\.yaml|config/publishing\\.json|public/brand/identity\\.json|docs/PUBLISHING\\.md|docs/design\\.pen)$",
    "^(openspec|\\.chorus|packages/landing|docs/(acceptance|blogs|_archive))/",
    "^docs/(codex-plugin-plan|pixel-view-budget)\\.md$",
    "(^|/)(__tests__|tests?)/|^public/test-|^scripts/publishing/",
    "\\.(png|jpe?g|gif|webp|ico|woff2?|ttf|glb|fig|pdf|mp4)$",
  ].join("|"),
);

const REPO = "[\\w.-]+/[\\w.-]+";
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const either = (...names) => [...new Set(names)].map(escape).join("|");
const VERSION = "\\d+\\.\\d+\\.\\d+(?:-[\\w.]*\\w)?";

/** The settings, the version, and the values before this change, which the texts may still have. */
export function readValues(root = ROOT, overrides = {}) {
  const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  const settings = json("config/publishing.json");
  return { ...settings, version: json("package.json").version, previous: committedSettings(root) ?? settings, ...overrides };
}

function committedSettings(root) {
  const { status, stdout } = spawnSync("git", ["show", "HEAD:config/publishing.json"], { cwd: root, encoding: "utf8" });
  return status === 0 ? JSON.parse(stdout) : undefined;
}

/** Matches what `npm install -g` gets by these settings, in any version. */
function installPattern({ installSource, packages }) {
  const source = installSource.split("{version}").map(escape).join(VERSION);
  const command = `(?<=npm install -g )(?:${source}|${escape(packages.cli)}(?:@${VERSION})?)(?![-\\w@/])`;
  // The file name that `npm pack` gives the CLI, on a release of any repository.
  const file = `${escape(packages.cli.replace(/^@/, "").replace("/", "-"))}-${VERSION}\\.tgz`;
  const release = `https://github\\.com/${REPO}/releases/download/[^/\\s]+/${file}`;
  return [release, ...(installSource.startsWith("https:") ? [source] : []), command].join("|");
}

/** Matches a package name, but not a folder such as `packages/chorus-pi`. */
const namePattern = (name) => `(?<![\\w@.${name.startsWith("@") ? "" : "/"}-])${escape(name)}(?![-\\w])`;

/**
 * One rule per kind of place. `pattern` matches exactly the text that `value` replaces.
 * Each of `files` must have the place; without `files`, any file may and at least one must.
 */
function rules(values) {
  const { repository, defaultBranch, pluginSource, packages, previous, chart, version } = values;
  const install = values.installSource.replaceAll("{version}", version);
  const source = `https://github.com/${repository}`;
  // Also `chorus` of any other owner.
  const plugins = `(?:[\\w.-]+/chorus|${either(previous.pluginSource, pluginSource)})(?![\\w-])`;
  const packageFiles = Object.values(PACKAGE_FILES);
  const branchAfter = (words) => new RegExp(`(?<=(?:${words}) \`)[^\`\\n]+(?=\`)`, "g");

  return [
    { key: "installSource", value: install, pattern: new RegExp(`${installPattern(previous)}|${installPattern(values)}`, "g") },
    // A package name has no releases page: these sentences then need new words.
    ...(install.includes("/releases/download/")
      ? [{ key: "installSource", value: releasesPage(install), files: ["README.md", "README.zh.md"], pattern: new RegExp(`(?<=\\()https://github\\.com/${REPO}/releases(?=\\))`, "g") }]
      : []),
    { key: "version", value: version, files: HERMES_STEPS, pattern: /(?<=^VERSION=)\d\S*/gm },
    { key: "version", value: version, files: ["src/lib/fork-release.ts"], pattern: /(?<=FORK_CLI_VERSION = ")[^"]+/g },

    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=marketplace add (?:https://github\\.com/)?)${plugins}`, "gi") },
    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=plugins install )${plugins}(?=/packages/chorus-hermes/)`, "gi") },
    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=^REPO=https://github\\.com/)${plugins}(?=\\.git$)`, "gim") },
    { key: "pluginSource", value: pluginSource, files: [".claude/skills/plugin-maintenance/SKILL.md"], pattern: new RegExp(`(?<=must exist in \`github\\.com/)${REPO}`, "g") },

    { key: "repository", value: repository, files: packageFiles, pattern: new RegExp(`(?<="url": "(?:git\\+)?https://github\\.com/)${REPO}?(?=(?:\\.git)?")`, "g") },
    { key: "repository", value: source, files: packageFiles.filter((path) => path !== PACKAGE_FILES.openclaw), pattern: new RegExp(`(?<="homepage": ")https://github\\.com/${REPO}(?=")`, "g") },
    { key: "repository", value: source, files: [".github/SECURITY.md"], pattern: new RegExp(`https://github\\.com/${REPO}(?=/(?:security/advisories/new|releases)\\))`, "g") },
    { key: "repository", value: repository, files: [".claude/skills/pr-workflow/SKILL.md", ".claude/skills/release/SKILL.md"], pattern: new RegExp(`(?<=^gh .* -R )${REPO}`, "gm") },
    { key: "repository", value: repository, files: ["docs/KUBERNETES.md", "docs/KUBERNETES.zh.md"], pattern: new RegExp(`(?<=git clone --depth 1 https://github\\.com/)${REPO}(?=\\.git )`, "g") },

    { key: "defaultBranch", value: defaultBranch, files: [".github/CONTRIBUTING.md"], pattern: branchAfter("Branch from|and target|pull request to") },
    { key: "defaultBranch", value: defaultBranch, files: [".github/SECURITY.md"], pattern: branchAfter("Fixes go to") },
    { key: "defaultBranch", value: defaultBranch, files: [".claude/skills/release/SKILL.md"], pattern: /(?<=(?:the version bump is a pull request\nto|the release is tagged on) `)[^`\n]+(?=`)/g },

    { key: "packages.cli", value: packages.cli, files: [PACKAGE_FILES.cli], pattern: /(?<=^ {2}"name": ")[^"]+/gm },
    { key: "packages.cli", value: packages.cli, files: ["CLAUDE.md"], pattern: /(?<=published to npm \(`)[^`]+/g },
    { key: "packages.cli", value: packages.cli, files: [".claude/skills/plugin-maintenance/SKILL.md"], pattern: /(?<=root `package\.json` \(`)[^`]+/g },
    ...["openclaw", "dsh", "pi"].map((key) => ({
      key: `packages.${key}`,
      value: packages[key],
      pattern: new RegExp(`${namePattern(previous.packages[key])}|${namePattern(packages[key])}`, "g"),
    })),

    { key: "chart", value: chart, files: ["docs/KUBERNETES.md", "docs/KUBERNETES.zh.md"], pattern: /(?<=^CHART=oci:\/\/)\S+/gm },
  ];
}

/** The text after every rule for its path, with the rule's value or `replacement` in each place. */
function apply(active, path, text, replacement) {
  return active
    .filter(({ files }) => !files || files.includes(path))
    .reduce((left, { pattern, value }) => left.replace(pattern, () => replacement ?? value), text);
}

/** The tracked text files that the command looks at, as `{ path: text }`. */
export function readTexts(root = ROOT) {
  const paths = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  const texts = {};
  for (const path of paths.split("\0")) {
    if (!path || SKIPPED.test(path)) continue;
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (stat?.isFile()) texts[path] = readFileSync(join(root, path), "utf8");
  }
  return texts;
}

/** The texts that differ from the settings, filled, plus the places that a rule expects but cannot find. */
export function fill(texts, values) {
  const active = rules(values);
  const changed = {};
  const lost = [];
  for (const { key, files, pattern } of active) {
    const found = (path) => texts[path]?.search(pattern) >= 0;
    for (const path of files ?? []) if (!found(path)) lost.push(`${path}: no place for ${key}`);
    if (!files && !Object.keys(texts).some(found)) lost.push(`no text has a place for ${key}`);
  }
  for (const [path, text] of Object.entries(texts)) {
    const filled = apply(active, path, text);
    if (filled !== text) changed[path] = filled;
  }
  return { changed, lost };
}

/** Our addresses that no rule covers. Links to pull requests and commits are records. */
export function strayAddresses(texts, values) {
  const ours = new RegExp(`(?:${either(values.repository, values.pluginSource)})(?![\\w-]|/(?:pulls?[/?]|commit/|tree/[0-9a-f]{7,40}/))|${escape(values.chart)}`, "gi");
  const active = rules(values);
  return Object.entries(texts).flatMap(([path, text]) =>
    [...apply(active, path, text, "").matchAll(ours)].map(([address]) => `${path}: ${address}`),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const { changed, lost } = fill(readTexts(), readValues());
  const paths = Object.keys(changed);
  const stale = check && paths.length > 0;
  // A rule without its place needs a person first, so nothing is written then.
  const write = !check && !lost.length;
  if (write) for (const path of paths) writeFileSync(join(ROOT, path), changed[path]);
  for (const path of paths) console.log(`${write ? "filled" : "differs"}: ${path}`);
  for (const problem of lost) console.error(`missing: ${problem}`);
  if (!paths.length && !lost.length) console.log("All texts match config/publishing.json.");
  if (lost.length) console.error("Did you fill another value before? Restore those files, but not config/publishing.json, and run this again.");
  if (stale) console.error("Run: pnpm publishing:fill");
  if (lost.length || stale) process.exitCode = 1;
}
