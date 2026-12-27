import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ideaBranchNameProblem, isValidBranchName, MAX_BRANCH_LENGTH, suggestBranchName } from "../branch-name";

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

describe("suggestBranchName", () => {
  const UUID = "ac4d2f80-9c47-4594-b9f9-4ad51f40968e";
  it.each([
    ["Record and show each idea's branch and PR for", "idea/ac4d2f80-record-and-show-each-idea-s-branch-and-pr-for"],
    ["  Fix: *bold* `code` & <b>tags</b> -- 100%!  ", "idea/ac4d2f80-fix-bold-code-b-tags-b-100"],
    ["../../etc; rm -rf $HOME @{x}.lock", "idea/ac4d2f80-etc-rm-rf-home-x-lock"],
    ["Café Übersicht", "idea/ac4d2f80-cafe-ubersicht"],
    ["添加 OAuth 登录", "idea/ac4d2f80-oauth"],
    ["导出任务", "idea/ac4d2f80"],
    ["2026 年 12 月", "idea/ac4d2f80"],
    ["🚀", "idea/ac4d2f80"],
    ["", "idea/ac4d2f80"],
    ["a".repeat(46), `idea/ac4d2f80-${"a".repeat(46)}`],
    ["a".repeat(47), "idea/ac4d2f80"],
    [`short ${"b".repeat(60)} end`, "idea/ac4d2f80-short"],
    ["word ".repeat(200), `idea/ac4d2f80${"-word".repeat(9)}`],
  ])("%j", (title, name) => {
    expect(suggestBranchName(UUID, title)).toBe(name);
    expect(name.length).toBeLessThanOrEqual(60);
    expect(ideaBranchNameProblem(name)).toBeNull();
  });
});

describe("ideaBranchNameProblem", () => {
  it.each([
    "idea/ac4d2f80-record", "feat/A_b.c-1", "a".repeat(MAX_BRANCH_LENGTH),
    // Not reserved: other names that only start or end like a reserved one.
    "maintenance", "main-2", "feat/main", "development", "release-1.2", "releases/1.2", "chorus-tasks/x", "idea/chorus-task/x", "ideas", "idea-2", "feat/idea",
  ])("accepts %j", (name) => expect(ideaBranchNameProblem(name)).toBeNull());
  it.each(["a b", "a;b", "$(x)", "`x`", "a&b", "a|b", "a'b", 'a"b', "füße/日本", "a@b", "a#b", "a\nb", "a~b"])("refuses the characters of %j", (name) => expect(ideaBranchNameProblem(name)).toBe("characters"));
  it.each(["", "HEAD", "-x", "/x", "x/", "a//b", ".x", "a/.b", "x.lock", "a..b", "x.", "a".repeat(MAX_BRANCH_LENGTH + 1)])("refuses %j, as git does", (name) => expect(ideaBranchNameProblem(name)).toBe("invalid"));
  // Agents push to the idea's branch without asking, so it is never a branch that people share, nor a task's temporary branch.
  it.each([
    "main", "master", "trunk", "develop", "Main", "MASTER", "Trunk", "DEVELOP", "release/1.2.x", "Release/2026/12", "RELEASE/x",
    "chorus-task/11111111-1111-4111-8111-111111111111", "Chorus-Task/x", "chorus-task/a/b",
    // The bare names: a branch with one of them stops git from creating any branch under it.
    "idea", "Idea", "release", "RELEASE", "chorus-task", "Chorus-Task",
  ])("refuses the reserved name %j", (name) => {
    expect(isValidBranchName(name)).toBe(true);
    expect(ideaBranchNameProblem(name)).toBe("reserved");
  });
  it("names the other problem first when a reserved start is not a valid name", () => {
    expect(ideaBranchNameProblem("release/")).toBe("invalid");
    expect(ideaBranchNameProblem("chorus-task/a b")).toBe("characters");
  });
});
