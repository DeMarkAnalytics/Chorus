import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORK_RELEASES_URL, isForkVersion } from "../../cli/fork-release.mjs";
import { FORK_CLI_INSTALL_COMMAND, FORK_CLI_VERSION } from "@/lib/fork-release";

// DeMark fork: every install instruction we ship must fetch our release tarball, at the version
// this tree builds. Upstream's npm package would silently replace the fork's CLI.
const ROOT = resolve(__dirname, "../..");
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };

const files = (path: string): string[] =>
  statSync(join(ROOT, path)).isDirectory()
    ? readdirSync(join(ROOT, path))
        .filter((name) => !["node_modules", "dist", "__tests__", "tests", ".venv"].includes(name))
        .flatMap((name) => files(join(path, name)))
    : /\.(md|sh|json|mjs|tsx?)$/.test(path) ? [path] : [];

const surfaces = [
  ...readdirSync(ROOT).filter((name) => /^README.*\.md$/.test(name)),
  ...readdirSync(join(ROOT, "docs")).filter((name) => name.endsWith(".md") && name !== "codex-plugin-plan.md") // a historical plan
    .map((name) => join("docs", name)),
  ...["public", "plugins/chorus", "packages/chorus-hermes", "packages/chorus-pi", "packages/chorus-dsh", "packages/openclaw-plugin", "src/components"].flatMap(files),
].map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));

describe("fork install sources", () => {
  it("builds a fork version, and the web app's command names it", () => {
    expect(isForkVersion(version)).toBe(true);
    expect(FORK_CLI_VERSION).toBe(version);
    expect(FORK_CLI_INSTALL_COMMAND).toBe(
      `npm install -g ${FORK_RELEASES_URL}/download/v${version}/chorus-aidlc-chorus-${version}.tgz`,
    );
  });

  it("gives the standalone skill's package.json the app's version, which agents compare to find updates", () => {
    expect(JSON.parse(readFileSync(join(ROOT, "public/skill/package.json"), "utf8")).version).toBe(version);
  });

  it("pins every install link and Hermes VERSION to this tree's version", () => {
    let links = 0;
    const stale: string[] = [];
    for (const { path, text } of surfaces) {
      for (const [url] of text.matchAll(/https:\/\/github\.com\/[\w-]+\/[\w-]+\/releases\/download\/[^\s"'`)\\]+/g)) {
        links += 1;
        if (!FORK_CLI_INSTALL_COMMAND.endsWith(` ${url}`)) stale.push(`${path}: ${url}`);
      }
      for (const [line, pinned] of text.matchAll(/^VERSION=(\S+)/gm)) {
        if (pinned !== version) stale.push(`${path}: ${line}`);
      }
    }
    expect(stale).toEqual([]);
    expect(links).toBeGreaterThan(30);
  });

  it("never tells anyone to install or run upstream's CLI", () => {
    const upstream = /(?:npm (?:install|i) -g|npx)(?: -y)? @chorus-aidlc\/chorus(?![-\w])|(?:marketplace add|plugins install) (?:https:\/\/github\.com\/)?Chorus-AIDLC\/chorus/i;
    const found = surfaces.flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, i) => (upstream.test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])),
    );
    // Dated test evidence for the upstream v0.21.1 release, not instructions.
    expect(found.filter((hit) => !/^packages\/chorus-hermes\/README\.md:\d+: `hermes plugins install .*chorus-cdk/.test(hit))).toEqual([]);
  });
});
