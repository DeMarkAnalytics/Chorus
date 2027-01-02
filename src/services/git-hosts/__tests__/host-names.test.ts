// Only a plugin knows its Git host. The code around the plugins works for every host, so it names none.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";
import { listGitHosts } from "../registry";

const SERVICES = "src/services";
const sources = (folder: string, name = /\.ts$/) => readdirSync(join(SERVICES, folder), { withFileTypes: true })
  .filter((entry) => entry.isFile() && name.test(entry.name)).map((entry) => join(SERVICES, folder, entry.name));

// registry.ts is the one place that lists the plugins.
const core = [...sources("git-hosts").filter((path) => !path.endsWith("registry.ts")), ...sources("idea-branches"), ...sources(".", /^pull-request-.*\.ts$/)];
const names = [...new Set(listGitHosts().flatMap(({ id, displayName, domain }) => [id, displayName, domain]).map((name) => name.toLowerCase()))];

describe("names of Git hosts", () => {
  it("looks at the core files, and finds the names where they belong", () => {
    expect(core).toEqual(expect.arrayContaining(["provider.ts", "connection.service.ts"].map((name) => join(SERVICES, "git-hosts", name))));
    expect(core).toEqual(expect.arrayContaining(["refresh.ts", "checks.ts"].map((name) => join(SERVICES, "idea-branches", name))));
    expect(core).toContain(join(SERVICES, "pull-request-review.service.ts"));
    expect(readFileSync(join(SERVICES, "git-hosts/providers/github.ts"), "utf8").toLowerCase()).toContain(names[0]);
  });

  it.each(core)("%s names none", (path) => {
    const text = readFileSync(path, "utf8").toLowerCase();
    expect(names.filter((name) => text.includes(name))).toEqual([]);
  });

  // Only a plugin's own part of the texts names its host. Everything else gets the name as a value.
  it.each(Object.entries({ en, zh, ja, ko }))("the texts about pull requests in %s name none", (_locale, messages) => {
    const { branches, tasks: { block }, notifications: { pullRequest, preferences }, integrations: { gitHosts }, pending } = messages;
    const texts = { label: branches.label, lines: branches.lines, watch: branches.watch, block, pullRequest, preferences, missing: gitHosts.missing, unreadable: gitHosts.checksUnreadable, pending };
    const text = JSON.stringify(texts).toLowerCase();
    expect(names.filter((name) => text.includes(name))).toEqual([]);
  });
});
