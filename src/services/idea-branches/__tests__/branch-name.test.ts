import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { isValidBranchName, MAX_BRANCH_LENGTH } from "../branch-name";

const VALID = ["main", "idea/ac4d2f80-record", "feat/a_b.c", "release/1.2.x", "füße/日本", "a@b", "a#b", "x-", "refs/heads/x", "a".repeat(MAX_BRANCH_LENGTH)];
const INVALID = [
  "", "@", "HEAD", "-x", "/x", "x/", "a//b", ".x", "a/.b", "x.lock", "a.lock/b", "a..b", "x.", "a b", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b",
  "a@{b", "a\tb", "a\nb", "a\u007fb",
];

describe("isValidBranchName", () => {
  it.each(VALID)("accepts %j", (name) => expect(isValidBranchName(name)).toBe(true));
  it.each([...INVALID, "a\u0000b", "a".repeat(MAX_BRANCH_LENGTH + 1)])("refuses %j", (name) => expect(isValidBranchName(name)).toBe(false));

  const hasGit = spawnSync("git", ["--version"]).status === 0;
  it.skipIf(!hasGit)("agrees with git", () => {
    const git = (name: string) => {
      try {
        execFileSync("git", ["check-ref-format", "--branch", name], { stdio: "ignore", cwd: "/" });
        return true;
      } catch {
        return false;
      }
    };
    // Git reads "@" as a short form of HEAD, so it accepts that one.
    for (const name of [...VALID, ...INVALID].filter((name) => name !== "@")) expect([name, isValidBranchName(name)]).toEqual([name, git(name)]);
  });
});
