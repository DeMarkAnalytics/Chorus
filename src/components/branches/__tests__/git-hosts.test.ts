import { expect, it } from "vitest";
import { listGitHosts } from "@/services/git-hosts/registry";
import { GIT_HOSTS } from "../git-hosts";

it("the pages know the name of every Git host in the registry", () => {
  expect(Object.fromEntries(Object.entries(GIT_HOSTS).map(([id, { name }]) => [id, name])))
    .toEqual(Object.fromEntries(listGitHosts().map(({ id, displayName }) => [id, displayName])));
});
