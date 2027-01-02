import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fill, readTexts, readValues, ROOT, strayAddresses } from "../fill.mjs";

// Each fill reads all tracked texts, which can take seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const texts = readTexts();
const values = readValues();
const read = (path) => readFileSync(join(ROOT, path), "utf8");

/** Lines that the filled texts gained, without the lines they had before. */
const newLines = (changed) =>
  Object.entries(changed).flatMap(([path, text]) => {
    const before = new Set(texts[path].split("\n"));
    return text.split("\n").filter((line) => !before.has(line));
  });

describe("texts filled from config/publishing.json", () => {
  it("match the file; run `pnpm publishing:fill` when this fails", () => {
    const { changed, lost } = fill(texts, values);
    expect(Object.keys(changed)).toEqual([]);
    expect(lost).toEqual([]);
  });

  it("name the same source code as the links that people see; change public/brand/identity.json by hand", () => {
    const { links } = JSON.parse(read("public/brand/identity.json"));
    expect(links.sourceCode).toBe(`https://github.com/${values.repository}`);
  });

  it("hold no address of ours that the command would miss", () => {
    expect(strayAddresses(texts, values)).toEqual([]);
  });

  it.each([
    ["README.md", /releases\/download\/v[^/]+/, "releases/download/v0.0.1"],
    ["docs/CONNECT_CODEX.md", /github\.com\/[\w-]+\/chorus\/releases\/download/, "github.com/Somebody/else/releases/download"],
    ["docs/CONNECT_CLAUDE_CODE.md", /marketplace add \S+/, "marketplace add Somebody/chorus"],
    ["docs/CONNECT_HERMES.md", /plugins install [\w-]+\/chorus\//, "plugins install Somebody/chorus/"],
    ["docs/CONNECT_HERMES.zh.md", /^REPO=.+/m, "REPO=https://github.com/Somebody/chorus.git"],
    ["packages/chorus-dsh/package.json", /git\+https:\/\/github\.com\/[^"]+/, "git+https://github.com/Somebody/else.git"],
    ["src/lib/fork-release.ts", /FORK_CLI_VERSION = "[^"]+/, 'FORK_CLI_VERSION = "0.0.1'],
    ["packages/chorus-hermes/README.md", /^VERSION=\S+/m, "VERSION=0.0.1"],
    ["docs/KUBERNETES.md", /oci:\/\/ghcr\.io\/\S+/, "oci://ghcr.io/somebody/charts/chorus"],
    ["docs/KUBERNETES.zh.md", /git clone --depth 1 \S+/, "git clone --depth 1 https://github.com/Somebody/else.git"],
  ])("reports and repairs a wrong address in %s", (path, right, wrong) => {
    const edited = texts[path].replace(right, () => wrong);
    expect(edited).not.toBe(texts[path]);
    expect(fill({ [path]: edited }, values).changed).toEqual({ [path]: texts[path] });
  });

  it("reports a place that is gone, and an address in a new form", () => {
    const path = ".github/SECURITY.md";
    const { lost } = fill({ ...texts, [path]: "Nothing here." }, values);
    expect(lost).toHaveLength(2);
    expect(fill({}, values).lost).toContain("no text has a place for installSource");
    const stray = (rest) => strayAddresses({ [path]: `See github.com/${values.repository}/${rest}.` }, values);
    expect(stray("wiki")).toHaveLength(1);
    expect(stray(`tree/${values.defaultBranch}/docs`)).toHaveLength(1);
    expect([...stray("tree/ead84dc6/spike"), ...stray("pull/348"), ...stray("commit/ead84dc6")]).toEqual([]);

    const longer = { ...values, repository: `${values.pluginSource}-next` };
    expect(strayAddresses({ [path]: `github.com/${longer.repository}/pull/12` }, longer)).toEqual([]);
    expect(strayAddresses({ [path]: `github.com/${longer.repository}/wiki` }, longer)).toHaveLength(1);
  });

  it("leaves the addresses of other projects alone", () => {
    const text = [
      "https://github.com/helm-unittest/helm-unittest/releases/download/v1.0.0/helm-unittest-1.0.0.tgz",
      "marketplace add anthropics/claude-plugins-official",
      "VERSION=1.2.3",
    ].join("\n");
    expect(fill({ "docs/example.md": text }, values).changed).toEqual({});
  });

  it.each(["@example/chorus@{version}", "https://example.com/chorus-{version}.tgz"])(
    "finds the install steps again after a version bump with %s",
    (installSource) => {
      const before = { ...values, installSource };
      const once = { ...texts, ...fill(texts, before).changed };
      const { changed, lost } = fill(once, { ...before, version: "9.9.9-demark.10" });
      expect(lost).toEqual([]);
      expect(changed["docs/CONNECT_CODEX.md"]).toContain(`npm install -g ${installSource.replace("{version}", "9.9.9-demark.10")}\n`);
    },
  );

  it("moves the source to a new repository and leaves install steps and plugin catalogs alone", () => {
    const moved = readValues(ROOT, { repository: "Example/moved", defaultBranch: "trunk" });
    const { changed, lost } = fill(texts, moved);
    expect(lost).toEqual([]);
    expect(Object.keys(changed).sort()).toEqual([
      ".claude/skills/pr-workflow/SKILL.md",
      ".claude/skills/release/SKILL.md",
      ".github/CONTRIBUTING.md",
      ".github/SECURITY.md",
      "docs/KUBERNETES.md",
      "docs/KUBERNETES.zh.md",
      "package.json",
      "packages/chorus-dsh/package.json",
      "packages/chorus-pi/package.json",
      "packages/openclaw-plugin/package.json",
    ]);
    expect(newLines(changed).join("\n")).not.toMatch(/releases\/download|marketplace add|plugins install/);
    expect(strayAddresses({ ...texts, ...changed }, moved)).toEqual([]);
  });

  it("fills new package names and a new install source, and can do it again", () => {
    const names = { cli: "example", openclaw: "@example/openclaw", dsh: "@example/dsh", pi: "@example/pi" };
    const first = readValues(ROOT, { packages: names, installSource: "example" });
    const once = { ...texts, ...fill(texts, first).changed };
    expect(once["docs/CONNECT_CODEX.md"]).toContain("npm install -g example\n");
    expect(once["docs/CONNECT_PI.md"]).toContain("pi install npm:@example/pi\n");
    expect(JSON.parse(once["packages/openclaw-plugin/package-lock.json"]).name).toBe("@example/openclaw");
    // Upstream's own package keeps its name in the warning about it.
    expect(once["public/chorus-plugin/skills/chorus-cli/SKILL.md"]).toContain("Never install @chorus-aidlc/chorus from npm");

    expect(Object.values(once).join("\n")).not.toMatch(/@chorus-aidlc\/chorus-(?:openclaw-plugin|dsh|pi)(?![-\w])/);

    const second = { ...first, previous: first, packages: { ...names, cli: "sample", pi: "@sample/pi" }, installSource: "sample" };
    const twice = { ...once, ...fill(once, second).changed };
    expect(twice["docs/CONNECT_CODEX.md"]).toContain("npm install -g sample\n");
    expect(twice["docs/CONNECT_PI.md"]).toContain("pi install npm:@sample/pi\n");
  });

  it.each([
    ["installSource", ["@example/chorus@{version}", "https://example.com/chorus-{version}.tgz", "sample@{version}"], "docs/CONNECT_CODEX.md"],
    ["pluginSource", ["Example/plugins", "Example/plugins-two"], "docs/CONNECT_CLAUDE_CODE.md"],
  ])("fills %s again after each of several changes", (key, steps, path) => {
    let now = texts;
    let previous = values;
    for (const step of steps) {
      const next = { ...previous, previous, [key]: step };
      const { changed, lost } = fill(now, next);
      expect(lost).toEqual([]);
      now = { ...now, ...changed };
      expect(now[path]).toContain(step.replace("{version}", values.version));
      previous = next;
    }
  });
});

describe("config/publishing.json", () => {
  it("is part of the npm package, because the CLI reads it", () => {
    expect(JSON.parse(read("package.json")).files).toContain("config/publishing.json");
  });

  it("gives each plugin a name with a scope, which cannot be mistaken for a folder or a plugin ID", () => {
    const { openclaw, dsh, pi } = values.packages;
    for (const name of [openclaw, dsh, pi]) expect(name).toMatch(/^@[^/]+\/[^/]+$/);
  });

  it("names the chart that is in this repository", () => {
    const [, name] = read("deploy/helm/chorus/Chart.yaml").match(/^name: (.+)$/m);
    expect(values.chart.split("/").at(-1)).toBe(name);
  });
});

describe("the off switch for publishing", () => {
  /** The text of one job: from its name to the next line with the same indent. */
  const job = (file, name) => {
    const [, body] = read(`.github/workflows/${file}`).split(new RegExp(`^  ${name}:\\n`, "m"));
    return body.split(/^ {0,2}[^\s#]/m)[0];
  };
  const condition = (file, name) => job(file, name).match(/^ {4}if: (.+)$/m)?.[1];
  const ON = "vars.PUBLISH_ENABLED == 'true'";

  it("is a condition of every job that publishes", () => {
    expect(condition("publish-npm.yml", "publish")).toBe(`${ON} && github.event_name == 'release'`);
    expect(condition("docker-publish.yml", "merge")).toBe(`${ON} && github.event_name != 'workflow_dispatch'`);
    expect(condition("helm-chart-publish.yml", "publish")).toBe(
      `${ON} && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)`,
    );
    // A manual start of the image job builds without pushing.
    expect(condition("docker-publish.yml", "build")).toBe(
      `github.event_name == 'workflow_dispatch' || (${ON} && needs.addresses.outputs.image != '')`,
    );
    expect(job("docker-publish.yml", "build")).toMatch(/if: github\.event_name != 'workflow_dispatch'\n +uses: docker\/login-action/);
  });

  it("leaves out the image when the file names none, and reads its name in a job without secrets", () => {
    expect(job("docker-publish.yml", "addresses")).not.toMatch(/secrets\./);
    for (const name of ["build", "merge"]) expect(job("docker-publish.yml", name)).toMatch(/^ {4}needs: .*\baddresses\b/m);
  });

  it("does not matter for the manual start of the npm job, which has no rights and publishes nothing", () => {
    const manual = job("publish-npm.yml", "manual");
    expect(manual).not.toMatch(/permissions:|npm |publish\.mjs|secrets\./);
    expect(read(".github/workflows/publish-npm.yml")).toMatch(/^permissions: \{\}$/m);
  });
});

describe("branch lists of the jobs", () => {
  it.each([
    ["test.yml", ["push", "pull_request"]],
    ["local-deployment.yml", ["pull_request"]],
    ["helm-chart-publish.yml", ["push"]],
  ])("%s runs for the default branch, also under its next name", (file, events) => {
    for (const event of events) {
      const [, branches] = read(`.github/workflows/${file}`).match(new RegExp(`^ {2}${event}:\\n {4}branches: \\[(.+)\\]$`, "m"));
      expect(branches.split(", ")).toEqual(expect.arrayContaining(["main", values.defaultBranch]));
    }
  });
});
