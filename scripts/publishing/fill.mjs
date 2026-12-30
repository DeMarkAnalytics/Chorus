#!/usr/bin/env node
// Writes the values of config/publishing.json into the texts that cannot read it.
//   node scripts/publishing/fill.mjs           write
//   node scripts/publishing/fill.mjs --check   write nothing, exit 1 when a text differs
// Keys and usage: docs/PUBLISHING.md

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releasesPage } from "../../cli/fork-release.mjs";
import { expectedPackages } from "../coordinated-npm-release/lib.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const PACKAGE_FILES = Object.fromEntries(
  expectedPackages.map(([directory, key]) => [key, posix.join(directory, "package.json")]),
);

// Records of the past, and tests, which state what they expect themselves.
const SKIPPED = new RegExp(
  [
    "^(CHANGELOG\\.md|pnpm-lock\\.yaml|config/publishing\\.json|docs/PUBLISHING\\.md|docs/design\\.pen)$",
    "^(openspec|\\.chorus|packages/landing|docs/(acceptance|blogs|_archive))/",
    "^docs/(codex-plugin-plan|pixel-view-budget)\\.md$",
    "(^|/)(__tests__|tests?)/|^public/test-|^scripts/publishing/",
    "\\.(png|jpe?g|gif|webp|ico|woff2?|ttf|glb|fig|pdf|mp4)$",
  ].join("|"),
);

const REPO = "[\\w.-]+/[\\w.-]+";
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const either = (...names) => [...new Set(names)].map(escape).join("|");

/** Everything the rules need: the settings, the version, and the package names in use until now. */
export function readValues(root = ROOT, overrides = {}) {
  const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  const previousNames = Object.fromEntries(
    Object.entries(PACKAGE_FILES).map(([key, path]) => [key, json(path).name]),
  );
  return { ...json("config/publishing.json"), version: json("package.json").version, previousNames, ...overrides };
}

/**
 * One rule per kind of place. `pattern` matches exactly the text that `value` replaces.
 * `files` lists the files that must have the place; without it, any file may.
 */
function rules(values) {
  const { repository, defaultBranch, pluginSource, packages, previousNames, chart, version } = values;
  const install = values.installSource.replaceAll("{version}", version);
  const source = `https://github.com/${repository}`;
  const packageFiles = Object.values(PACKAGE_FILES);
  const branchAfter = (words) => new RegExp(`(?<=(?:${words}) \`)[^\`\\n]+(?=\`)`, "g");

  return [
    { key: "installSource", value: install, pattern: new RegExp(`https://github\\.com/${REPO}/releases/download/[^\\s"'\`)\\\\]+?\\.tgz`, "g") },
    { key: "installSource", value: install, pattern: new RegExp(`(?<=npm install -g )(?:${either(install, previousNames.cli)})(?![-\\w@/])`, "g") },
    // A package name has no releases page: these sentences then need new words.
    ...(install.includes("/releases/download/")
      ? [{ key: "installSource", value: releasesPage(install), files: ["README.md", "README.zh.md"], pattern: new RegExp(`(?<=\\()https://github\\.com/${REPO}/releases(?=\\))`, "g") }]
      : []),
    { key: "version", value: version, pattern: /(?<=^VERSION=)\d\S*/gm },
    { key: "version", value: version, files: ["src/lib/fork-release.ts"], pattern: /(?<=FORK_CLI_VERSION = ")[^"]+/g },

    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=marketplace add (?:https://github\\.com/)?)${REPO}`, "g") },
    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=plugins install )${REPO}(?=/packages/chorus-hermes/)`, "g") },
    { key: "pluginSource", value: pluginSource, pattern: new RegExp(`(?<=^REPO=https://github\\.com/)${REPO}(?=\\.git$)`, "gm") },
    { key: "pluginSource", value: pluginSource, files: [".claude/skills/plugin-maintenance/SKILL.md"], pattern: new RegExp(`(?<=must exist in \`github\\.com/)${REPO}`, "g") },

    { key: "repository", value: repository, files: packageFiles, pattern: new RegExp(`(?<="url": "(?:git\\+)?https://github\\.com/)${REPO}?(?=(?:\\.git)?")`, "g") },
    { key: "repository", value: source, files: packageFiles.filter((path) => path !== PACKAGE_FILES.openclaw), pattern: new RegExp(`(?<="homepage": ")https://github\\.com/${REPO}(?=")`, "g") },
    { key: "repository", value: source, files: [".github/SECURITY.md"], pattern: new RegExp(`https://github\\.com/${REPO}(?=/(?:security/advisories/new|releases)\\))`, "g") },

    { key: "defaultBranch", value: defaultBranch, files: [".github/CONTRIBUTING.md"], pattern: branchAfter("Branch from|and target|pull request to") },
    { key: "defaultBranch", value: defaultBranch, files: [".github/SECURITY.md"], pattern: branchAfter("Fixes go to") },
    { key: "defaultBranch", value: defaultBranch, files: [".claude/skills/release/SKILL.md"], pattern: /(?<=(?:the version bump is a pull request\nto|the release is tagged on) `)[^`\n]+(?=`)/g },

    { key: "packages.cli", value: packages.cli, files: [PACKAGE_FILES.cli], pattern: /(?<=^ {2}"name": ")[^"]+/gm },
    { key: "packages.cli", value: packages.cli, files: ["CLAUDE.md"], pattern: /(?<=published to npm \(`)[^`]+/g },
    { key: "packages.cli", value: packages.cli, files: [".claude/skills/plugin-maintenance/SKILL.md"], pattern: /(?<=root `package\.json` \(`)[^`]+/g },
    ...["openclaw", "dsh", "pi"].map((key) => ({
      key: `packages.${key}`,
      value: packages[key],
      pattern: new RegExp(`(?<![\\w@/.-])(?:${either(previousNames[key], packages[key])})(?![-\\w])`, "g"),
    })),

    { key: "chart", value: chart, files: ["docs/KUBERNETES.md", "docs/KUBERNETES.zh.md"], pattern: /(?<=oci:\/\/)ghcr\.io\/[\w.-]+\/charts\/[\w.-]+/g },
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
    for (const path of files ?? []) {
      if (!texts[path]?.match(pattern)) lost.push(`${path}: no place for ${key}`);
    }
  }
  for (const [path, text] of Object.entries(texts)) {
    const filled = apply(active, path, text);
    if (filled !== text) changed[path] = filled;
  }
  return { changed, lost };
}

/** Our addresses that no rule covers. Links to pull requests and commits are records. */
export function strayAddresses(texts, values) {
  const ours = new RegExp(`(?:${either(values.repository, values.pluginSource)})(?!/(?:pulls?|commit|tree)[/?])|${escape(values.chart)}`, "gi");
  const active = rules(values);
  return Object.entries(texts).flatMap(([path, text]) =>
    [...apply(active, path, text, "").matchAll(ours)].map(([address]) => `${path}: ${address}`),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const { changed, lost } = fill(readTexts(), readValues());
  // The package files come last: they hold the old names that a repeated run needs.
  const last = (path) => Number(Object.values(PACKAGE_FILES).includes(path));
  const paths = Object.keys(changed).sort((a, b) => last(a) - last(b));
  const stale = check && paths.length > 0;
  if (!check) for (const path of paths) writeFileSync(join(ROOT, path), changed[path]);
  for (const path of paths) console.log(`${check ? "differs" : "filled"}: ${path}`);
  for (const problem of lost) console.error(`missing: ${problem}`);
  if (!paths.length && !lost.length) console.log("All texts match config/publishing.json.");
  if (stale) console.error("Run: pnpm publishing:fill");
  if (lost.length || stale) process.exitCode = 1;
}
