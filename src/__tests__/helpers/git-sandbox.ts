import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface ShellResult { status: number; stdout: string; stderr: string }
export type GitSandbox = ReturnType<typeof gitSandbox>;

/** A temporary folder for real Git repositories, without the host's own git settings (signing, hooks, a default branch name, an editor). */
export function gitSandbox(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const env = {
    NODE_ENV: "test" as const,
    PATH: process.env.PATH ?? "",
    HOME: dir,
    GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_AUTHOR_NAME: "Agent", GIT_AUTHOR_EMAIL: "agent@example.invalid",
    GIT_COMMITTER_NAME: "Agent", GIT_COMMITTER_EMAIL: "agent@example.invalid",
    LC_ALL: "C",
  };
  writeFileSync(env.GIT_CONFIG_GLOBAL, "[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
  return {
    dir, env,
    shell(cwd: string, command: string, extraEnv: Record<string, string> = {}): ShellResult {
      const result = spawnSync("bash", ["-c", command], { cwd, env: { ...env, ...extraEnv }, encoding: "utf8" });
      if (result.error) throw result.error;
      return { status: result.status ?? -1, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
    },
    /** A git command of the test's own, for setting a scene and for reading the result. It must succeed. */
    git: (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
