import { expect, it } from "vitest";
import { listGitHosts } from "@/services/git-hosts/registry";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";
import { GIT_HOSTS } from "../git-hosts";

it("the pages know the name of every Git host in the registry", () => {
  expect(Object.fromEntries(Object.entries(GIT_HOSTS).map(([id, { name }]) => [id, name])))
    .toEqual(Object.fromEntries(listGitHosts().map(({ id, displayName }) => [id, displayName])));
});

// The IDs that the plugin of each host gives for a missing permission.
const PERMISSIONS: Record<string, string[]> = { github: ["actions", "commit_statuses"] };

it.each(Object.entries({ en, zh, ja, ko }))("Settings has the token texts of every Git host in %s", (_locale, messages) => {
  const texts = messages.integrations.gitHosts as Record<string, unknown>;
  for (const { id } of listGitHosts()) {
    expect(texts[id]).toEqual({
      tokenHelp: expect.any(String), tokenFormat: expect.any(String),
      permissions: Object.fromEntries(PERMISSIONS[id].map((permission) => [permission, expect.stringMatching(/<b>.+<\/b>/)])),
    });
  }
});
