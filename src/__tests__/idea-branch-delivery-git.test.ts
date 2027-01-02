import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { deliverySection } from "./helpers/delivery-section";
import { gitSandbox, type ShellResult } from "./helpers/git-sandbox";

// Runs the git commands of "Deliver to the idea's branch" in the develop skill against a local bare repository and several clones.
// Every command is taken from the section's own text: `run` refuses a command that the section does not contain, and the last test
// fails when the section has a git command that no test ran. It needs no network.
const root = path.resolve(__dirname, "../..");
const section = deliverySection(readFileSync(path.join(root, "public/skill/develop-chorus/SKILL.md"), "utf8"));
const taskReview = readFileSync(path.join(root, "public/skill/task-reviewer-chorus/SKILL.md"), "utf8");
const finalReview = readFileSync(path.join(root, "public/skill/code-reviewer-chorus/SKILL.md"), "utf8");

const BRANCH = "idea/ab12cd34-one-branch";
const BASE = "main";
const TASK_A = "11111111-1111-4111-8111-111111111111";
const TASK_B = "22222222-2222-4222-8222-222222222222";
// The name of the mark is the section's own, so a test that needs a mark of its own worktree fails when the section changes it.
const SAVED = section.match(/^SAVED="([^"]+)"/m)?.[1] ?? "";

const { dir: sandbox, env: gitEnv, shell, git, remove } = gitSandbox("chorus-delivery-git-");
afterAll(remove);

/** One agent's clone, with the variables that the section tells the agent to set. */
interface Agent { dir: string; task: string }

const used = new Set<string>();

/** Runs a command exactly as the section has it, with the section's variables. `fill` replaces the `<...>` parts. */
function run(agent: Agent, command: string, fill: Record<string, string> = {}, extraEnv: Record<string, string> = {}): ShellResult {
  if (!section.includes(command)) throw new Error(`The section does not contain this command: ${command}`);
  for (const line of command.split("\n")) used.add(line.trim()); // a block of two commands counts for both
  const filled = Object.entries(fill).reduce((text, [name, value]) => text.replaceAll(`<${name}>`, value), command);
  return shell(agent.dir, filled, {
    TASK: agent.task, BRANCH, BASE, TASK_BRANCH: `chorus-task/${agent.task}`, SAVED: SAVED.replace("$TASK", agent.task), ...extraEnv,
  });
}

/** The same, for a command that must succeed. */
function ok(agent: Agent, command: string, fill: Record<string, string> = {}): string {
  const result = run(agent, command, fill);
  if (result.status !== 0) throw new Error(`${command}\nexit ${result.status}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const FETCH_PRUNE = "git fetch --prune origin";
const HAS_BRANCH = 'git rev-parse --verify --quiet "refs/remotes/origin/$BRANCH"';
const CREATE_BRANCH = 'git push origin "refs/remotes/origin/$BASE:refs/heads/$BRANCH"';
const HAS_LOCAL = 'git rev-parse --verify --quiet "refs/heads/$TASK_BRANCH"';
const HAS_REMOTE = 'git rev-parse --verify --quiet "refs/remotes/origin/$TASK_BRANCH"';
const MARK = 'git rev-parse --verify --quiet "$SAVED"';
const WORKTREES = "git worktree list";
const PRUNE = "git worktree prune";
const MARK_MERGING = 'git update-ref "refs/worktree/chorus-merging/$TASK" HEAD';
const CLEAR_MERGING = 'git update-ref -d "refs/worktree/chorus-merging/$TASK"';
const OTHER_MERGING = 'git -C "$OTHER" rev-parse --verify --quiet "refs/worktree/chorus-merging/$TASK"';
const SWITCH = 'git switch "$TASK_BRANCH"';
const REBASE = 'git rebase "origin/$BRANCH"';
const KEEP_OLD = 'git branch -m "$TASK_BRANCH" "$TASK_BRANCH-old-$(git rev-parse --short "refs/heads/$TASK_BRANCH")"';
const MARK_FROM_REMOTE = 'git update-ref "$SAVED" "refs/remotes/origin/$TASK_BRANCH"';
const CONTINUE_TASK = 'git switch -c "$TASK_BRANCH" --no-track "origin/$TASK_BRANCH"';
const CLEAR_MARK = 'git update-ref -d "$SAVED"';
const NEW_TASK = 'git switch -c "$TASK_BRANCH" --no-track "origin/$BRANCH"';
const COMMIT = 'git commit -m "<what changed>" --trailer "Chorus-Task: $TASK"';
const SAVE =
  'git push --force-with-lease="refs/heads/$TASK_BRANCH:$(git rev-parse --verify --quiet "$SAVED")" origin "refs/heads/$TASK_BRANCH:refs/heads/$TASK_BRANCH"';
const MARK_SAVED = 'git update-ref "$SAVED" "refs/heads/$TASK_BRANCH"';
// Steps 3 and 7 as the section prints them: the mark changes only after git accepted the push.
const SAVE_BLOCK = `${SAVE} &&\n  ${MARK_SAVED}`;
const FETCH = "git fetch origin";
const DELIVER = 'git push origin "HEAD:refs/heads/$BRANCH"';
const CONFLICTS_WITH_BASE = 'git merge-tree --write-tree "origin/$BRANCH" "origin/$BASE"';
const DETACH = 'git switch --detach "origin/$BRANCH"';
const MERGE_BASE = 'git merge "origin/$BASE"';
const TRY_MERGE = 'git merge --no-commit --no-ff "origin/$BASE"';
const DELETE_SAVED =
  'git push --force-with-lease="refs/heads/$TASK_BRANCH:$(git rev-parse --verify --quiet "$SAVED")" origin ":refs/heads/$TASK_BRANCH"';
const DELETE_BLOCK = `${DELETE_SAVED} &&\n  ${CLEAR_MARK}`;
const PR_STATE = "gh pr view '<pullRequestUrl>' --json state --jq .state";
const MY_COMMITS = `git log "origin/$BASE..origin/$BRANCH" --grep="^Chorus-Task: $TASK" --format='%h %s'`;
const ALL_COMMITS = `git log "origin/$BASE..origin/$BRANCH" --format='%h %s %(trailers:key=Chorus-Task,valueonly)'`;

/** A bare repository with one commit on main, and the clone that the test uses to move main. */
function scene(name: string) {
  const dir = path.join(sandbox, name);
  const remote = path.join(dir, "remote.git");
  git(sandbox, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  const clone = (who: string, task = ""): Agent => {
    git(sandbox, "clone", "--quiet", remote, path.join(dir, who));
    return { dir: path.join(dir, who), task };
  };
  const main = clone("main-author");
  git(main.dir, "switch", "--quiet", "-c", "main");
  write(main, "base.txt", "line one\nline two\nline three\n");
  git(main.dir, "add", "-A");
  git(main.dir, "commit", "--quiet", "-m", "base: first commit");
  git(main.dir, "push", "--quiet", "origin", "main");
  /** Adds a commit to main on the remote, as a merged pull request of other work does. */
  const moveMain = (file: string, text: string, subject: string) => {
    write(main, file, text);
    git(main.dir, "add", "-A");
    git(main.dir, "commit", "--quiet", "-m", subject);
    git(main.dir, "push", "--quiet", "origin", "main");
    return git(main.dir, "rev-parse", "HEAD");
  };
  return { remote, clone, moveMain };
}

function write(agent: Agent, file: string, text: string): void {
  writeFileSync(path.join(agent.dir, file), text);
}

const remoteRef = (remote: string, ref: string) => git(remote, "rev-parse", "--verify", "--quiet", ref);
const remoteHeads = (remote: string) => git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads");
const subjects = (dir: string, range: string) => git(dir, "log", "--format=%s", range).split("\n").filter(Boolean);
const head = (agent: Agent) => git(agent.dir, "rev-parse", "HEAD");

function reviewCommand(agent: Agent, prompt: string, prefix: string, variables: Record<string, string>) {
  const command = [...prompt.matchAll(/^[ \t]*(git [^`\n]+)$|`(git [^`\n]+)`/gm)]
    .map((match) => match[1] ?? match[2])
    .filter((line) => line.startsWith(prefix));
  expect(command, prefix).toHaveLength(1);
  const result = shell(agent.dir, command[0], { BASE, BRANCH, ...variables });
  expect(result, command[0]).toMatchObject({ status: 0, stderr: "" });
  return result.stdout;
}

describe("Git commands for shared pull request reviews", () => {
  const taskCommits = (reviewer: Agent, task: string) =>
    reviewCommand(reviewer, taskReview, "git log --no-merges --reverse", { TASK: task });
  const newCommits = (reviewer: Agent, reviewed: string) =>
    reviewCommand(reviewer, finalReview, "git log --no-merges --format=", { REVIEWED: reviewed });
  const newMerges = (reviewer: Agent, reviewed: string) =>
    reviewCommand(reviewer, finalReview, "git rev-list --merges", { REVIEWED: reviewed });
  const mergeDiff = (reviewer: Agent, merge: string) =>
    reviewCommand(reviewer, finalReview, "git show --remerge-diff", { MERGE: merge });

  function reviewScene(name: string) {
    const { clone, moveMain } = scene(name);
    const author = clone("author", TASK_A);
    git(author.dir, "switch", "-c", BRANCH);
    const firstTask = commit(author, "base.txt", "line one\nchanged by task A\nline three\n", "task A");
    const secondTask = commit({ ...author, task: TASK_B }, "task-b.txt", "task B\n", "task B");
    git(author.dir, "push", "origin", BRANCH);
    return { author, clone, moveMain, firstTask, secondTask };
  }

  it("finds only the commits bearing the requested task's exact line", () => {
    const { author, clone, firstTask, secondTask } = reviewScene("review-tasks");
    git(author.dir, "commit", "--allow-empty", "-m", "untagged",
      "-m", `This text mentions Chorus-Task: ${TASK_A}\n\nChorus-Task: ${TASK_B}-other`);
    git(author.dir, "push", "origin", BRANCH);
    const reviewer = clone("reviewer");
    expect(taskCommits(reviewer, TASK_A)).toBe(firstTask);
    expect(taskCommits(reviewer, TASK_B)).toBe(secondTask);
    expect(newCommits(reviewer, firstTask).split("\n")).toEqual([
      expect.stringMatching(/^[0-9a-f]+ untagged$/), expect.stringMatching(/^[0-9a-f]+ task B$/),
    ]);
  });

  it("finds a clean update from main after fetching, even if main was stale", () => {
    const { author, clone, moveMain, secondTask } = reviewScene("review-clean-update");
    const reviewer = clone("reviewer");
    const mainUpdate = moveMain("main.txt", "from main\n", "main-only change");
    git(author.dir, "fetch", "origin");
    git(author.dir, "merge", "--no-edit", "origin/main");
    const merge = head(author);
    // Simulate a reviewer who refreshed the PR branch without fetching main.
    git(author.dir, "push", "origin", BRANCH);
    git(reviewer.dir, "fetch", "origin", `refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`);
    expect(git(reviewer.dir, "rev-parse", "origin/main")).not.toBe(mainUpdate);
    expect(newCommits(reviewer, secondTask)).toMatch(/ main-only change$/);

    git(reviewer.dir, "fetch", "origin");
    expect(git(reviewer.dir, "rev-parse", "origin/main")).toBe(mainUpdate);
    expect(newCommits(reviewer, secondTask)).toBe("");
    expect(newMerges(reviewer, secondTask)).toBe(merge);
    expect(mergeDiff(reviewer, merge)).toBe("");
  });

  it.each(["resolved conflict", "extra merge edit"])("finds the %s even when no new non-merge commits remain", (scenario) => {
    const { author, clone, moveMain, secondTask } = reviewScene(`review-${scenario.replaceAll(" ", "-")}`);
    if (scenario === "resolved conflict") {
      moveMain("base.txt", "line one\nchanged on main\nline three\n", "main conflict");
    } else {
      moveMain("main.txt", "from main\n", "main-only change");
    }
    git(author.dir, "fetch", "origin");
    const mergeResult = shell(author.dir, "git merge --no-commit --no-ff origin/main");
    expect(mergeResult.status).toBe(scenario === "resolved conflict" ? 1 : 0);
    write(author, "base.txt", `line one\n${scenario}\nline three\n`);
    git(author.dir, "add", "base.txt");
    git(author.dir, "commit", "-m", scenario);
    git(author.dir, "push", "origin", BRANCH);
    const reviewer = clone("reviewer");
    expect(newCommits(reviewer, secondTask)).toBe("");
    expect(newMerges(reviewer, secondTask)).toBe(head(author));
    expect(mergeDiff(reviewer, head(author))).toContain(`+${scenario}`);
  });
});

/** Find worktrees that use this task branch, including a detached merge in step 6. */
function worktreesWithTaskBranch(agent: Agent): string[] {
  return ok(agent, WORKTREES).split("\n").flatMap((line) => {
    const [, dir, state] = line.match(/^(.*?)\s+[0-9a-f]+\s+(.*)$/) ?? [];
    if (state === `[chorus-task/${agent.task}]` ||
      (state === "(detached HEAD)" && run(agent, OTHER_MERGING, {}, { OTHER: dir }).status === 0)) {
      return [realpathSync(dir)];
    }
    return [];
  });
}

/** Step 1 as the section has it. Returns the case that it took. */
function start(agent: Agent): "in another worktree" | "resume merge" | "current" | "taken over by another agent" | "continued" | "new" {
  ok(agent, FETCH_PRUNE);
  if (run(agent, HAS_BRANCH).stdout === "") {
    run(agent, CREATE_BRANCH); // a refusal means that another agent created it
    ok(agent, FETCH_PRUNE);
  }
  if (worktreesWithTaskBranch(agent).some((dir) => dir !== realpathSync(agent.dir))) return "in another worktree";
  if (!git(agent.dir, "branch", "--show-current") && run(agent, OTHER_MERGING, {}, { OTHER: agent.dir }).status === 0) {
    return "resume merge";
  }
  let keptOld = false;
  if (run(agent, HAS_LOCAL).stdout !== "") {
    const onRemote = run(agent, HAS_REMOTE).stdout;
    if (run(agent, MARK).stdout === onRemote) {
      ok(agent, SWITCH);
      if (onRemote === "") ok(agent, REBASE);
      return "current";
    }
    ok(agent, KEEP_OLD);
    keptOld = true;
  }
  if (run(agent, HAS_REMOTE).stdout !== "") {
    ok(agent, MARK_FROM_REMOTE);
    ok(agent, CONTINUE_TASK);
    return keptOld ? "taken over by another agent" : "continued";
  }
  ok(agent, CLEAR_MARK);
  ok(agent, NEW_TASK);
  return keptOld ? "taken over by another agent" : "new";
}

/** Step 2: one commit for the agent's task. */
function commit(agent: Agent, file: string, text: string, subject: string): string {
  write(agent, file, text);
  git(agent.dir, "add", "-A");
  ok(agent, COMMIT, { "what changed": subject });
  return head(agent);
}

/** Step 3, both commands as one block, as an agent pastes it. */
const save = (agent: Agent): ShellResult => run(agent, SAVE_BLOCK);

/** Step 4 without conflicts: repeats until git accepts the push. Returns how many pushes it took. */
function deliver(agent: Agent): number {
  for (let pushes = 1; pushes <= 5; pushes++) {
    ok(agent, FETCH);
    ok(agent, REBASE);
    if (run(agent, DELIVER).status === 0) return pushes;
  }
  throw new Error("git refused the push five times");
}

/** Step 7. */
function cleanUp(agent: Agent): ShellResult | null {
  if (run(agent, MARK).stdout === "") return null;
  return run(agent, DELETE_BLOCK); // both commands as one block
}

describe("the git commands of \"Deliver to the idea's branch\"", { timeout: 120_000 }, () => {
  it("runs with a git that has every command of the section", () => {
    const [major, minor] = ok({ dir: sandbox, task: "" }, "git --version").match(/(\d+)\.(\d+)/)!.slice(1).map(Number);
    expect(major > 2 || (major === 2 && minor >= 38), `git ${major}.${minor} is older than 2.38`).toBe(true);
    expect(section).toContain("The commands as written need git 2.38.");
  });

  it("two agents create the idea's branch at once, and both go on from the same branch", () => {
    const { remote, clone } = scene("create-at-once");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    for (const agent of [a, b]) {
      ok(agent, FETCH_PRUNE);
      expect(run(agent, HAS_BRANCH).stdout).toBe("");
    }
    ok(a, CREATE_BRANCH);
    ok(b, CREATE_BRANCH); // the same commit again: nothing to do
    for (const agent of [a, b]) ok(agent, FETCH_PRUNE);
    expect(run(a, HAS_BRANCH).stdout).toBe(remoteRef(remote, `refs/heads/${BRANCH}`));
    expect(run(b, HAS_BRANCH).stdout).toBe(run(a, HAS_BRANCH).stdout);
    // Creating it does not check it out: both are still on main.
    expect(git(a.dir, "branch", "--show-current")).toBe("main");
  });

  it("the second of two agents is refused when main moved in between, and uses the branch that exists", () => {
    const { remote, clone, moveMain } = scene("create-refused");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    ok(a, FETCH_PRUNE);
    moveMain("other.txt", "other work\n", "main: other work");
    ok(b, FETCH_PRUNE);
    ok(b, CREATE_BRANCH); // b knows the newer main
    const created = remoteRef(remote, `refs/heads/${BRANCH}`);
    const refused = run(a, CREATE_BRANCH); // a would move the branch back
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/rejected/);
    expect(remoteRef(remote, `refs/heads/${BRANCH}`)).toBe(created);
    expect(start(a)).toBe("new");
    expect(start(b)).toBe("new");
    expect(head(a)).toBe(created);
    expect(head(b)).toBe(created);
  });

  it("main moves between two starts, and none of its commits is copied onto the idea's branch", () => {
    const { remote, clone, moveMain } = scene("main-moves");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    expect(start(a)).toBe("new");
    const branchStart = head(a);
    const newer = moveMain("other.txt", "other work\n", "main: other work");
    expect(start(b)).toBe("new");
    expect(head(b)).toBe(branchStart); // from the idea's branch, not from the newer main
    commit(a, "a.txt", "from a\n", "a: first");
    commit(b, "b.txt", "from b\n", "b: first");
    expect(deliver(a)).toBe(1);
    expect(deliver(b)).toBe(1);

    expect(subjects(remote, `${branchStart}..refs/heads/${BRANCH}`).sort()).toEqual(["a: first", "b: first"]);
    expect(subjects(remote, `refs/heads/${BRANCH}`)).not.toContain("main: other work");
    expect(spawnSync("git", ["merge-base", "--is-ancestor", newer, `refs/heads/${BRANCH}`], { cwd: remote, env: gitEnv }).status).toBe(1);
    expect(git(remote, "ls-tree", "--name-only", `refs/heads/${BRANCH}`).split("\n").sort()).toEqual(["a.txt", "b.txt", "base.txt"]);
  });

  it("a task that starts from a newer main would copy main's commits, which is why a task starts from the idea's branch", () => {
    const { remote, clone, moveMain } = scene("why-not-from-main");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    expect(start(a)).toBe("new");
    commit(a, "a.txt", "from a\n", "a: first");
    deliver(a);
    const newer = moveMain("other.txt", "other work\n", "main: other work");
    // b does it wrong: its branch starts from main.
    ok(b, FETCH_PRUNE);
    git(b.dir, "switch", "--quiet", "-c", `chorus-task/${TASK_B}`, "--no-track", `origin/${BASE}`);
    commit(b, "b.txt", "from b\n", "b: first");
    deliver(b);
    const onBranch = subjects(remote, `${newer}..refs/heads/${BRANCH}`);
    expect(onBranch).toContain("main: other work"); // a copy with another commit id
  });

  it("a refused push is accepted after the repeat, with both tasks' commits present", () => {
    const { remote, clone } = scene("refused-push");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    commit(a, "a.txt", "from a\n", "a: first");
    commit(b, "b.txt", "from b\n", "b: first");
    for (const agent of [a, b]) {
      ok(agent, FETCH);
      ok(agent, REBASE);
    }
    ok(a, DELIVER);
    const delivered = remoteRef(remote, `refs/heads/${BRANCH}`);
    const refused = run(b, DELIVER);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/rejected/);
    expect(remoteRef(remote, `refs/heads/${BRANCH}`)).toBe(delivered); // nothing was overwritten

    expect(deliver(b)).toBe(1);
    expect(subjects(remote, `refs/heads/${BASE}..refs/heads/${BRANCH}`)).toEqual(["b: first", "a: first"]);
    // a's commit is still the same commit: b replayed only its own.
    expect(git(remote, "rev-parse", `refs/heads/${BRANCH}~1`)).toBe(delivered);
  });

  it("a conflict stops the rebase and names the other task; the agent fixes it or gives up without losing work", () => {
    const { remote, clone } = scene("conflict");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    commit(a, "base.txt", "line one\nline two from a\nline three\n", "a: change line two");
    const mine = commit(b, "base.txt", "line one\nline two from b\nline three\n", "b: change line two");
    deliver(a);

    ok(b, FETCH);
    const stopped = run(b, REBASE);
    expect(stopped.status).not.toBe(0);
    expect(`${stopped.stdout}\n${stopped.stderr}`).toMatch(/CONFLICT/);
    expect(existsSync(path.join(b.dir, ".git/rebase-merge"))).toBe(true);
    // The commit that b conflicts with says which task it belongs to.
    expect(git(b.dir, "log", "-1", "--format=%(trailers:key=Chorus-Task,valueonly)", `origin/${BRANCH}`)).toBe(TASK_A);

    // The two tasks want opposite things: b gives up and still has its commit.
    ok(b, "git rebase --abort");
    expect(head(b)).toBe(mine);
    expect(existsSync(path.join(b.dir, ".git/rebase-merge"))).toBe(false);

    // Or b fixes it, and the push is accepted.
    ok(b, FETCH);
    expect(run(b, REBASE).status).not.toBe(0);
    write(b, "base.txt", "line one\nline two from a and b\nline three\n");
    git(b.dir, "add", "base.txt");
    ok(b, "git rebase --continue");
    ok(b, DELIVER);
    expect(subjects(remote, `refs/heads/${BASE}..refs/heads/${BRANCH}`)).toEqual(["b: change line two", "a: change line two"]);
    expect(git(remote, "log", "-1", "--format=%(trailers:key=Chorus-Task,valueonly)", `refs/heads/${BRANCH}`)).toBe(TASK_B);
  });

  it("another clone continues from the temporary branch; the earlier agent's save and delete are refused, also after a fetch", () => {
    const { remote, clone } = scene("take-over");
    const taskBranch = `refs/heads/chorus-task/${TASK_A}`;
    const earlier = clone("earlier", TASK_A);
    expect(start(earlier)).toBe("new");
    const first = commit(earlier, "a.txt", "half done\n", "a: half done");
    expect(save(earlier).status).toBe(0); // the first save: the lease says that the branch must not exist
    expect(remoteRef(remote, taskBranch)).toBe(first);
    expect(run(earlier, MARK).stdout).toBe(first);

    // Another agent takes the task over in its own clone.
    const later = clone("later", TASK_A);
    expect(start(later)).toBe("continued");
    expect(head(later)).toBe(first);
    expect(run(later, MARK).stdout).toBe(first);
    const second = commit(later, "a.txt", "half done\nmore\n", "a: more");
    expect(save(later).status).toBe(0);
    expect(remoteRef(remote, taskBranch)).toBe(second);

    // The earlier agent does not know and works on.
    const unsaved = commit(earlier, "a.txt", "half done\nanother way\n", "a: another way");
    const refusedSave = save(earlier);
    expect(refusedSave.status).not.toBe(0);
    expect(refusedSave.stderr).toMatch(/stale info/);
    const refusedDelete = cleanUp(earlier)!;
    expect(refusedDelete.status).not.toBe(0);
    expect(refusedDelete.stderr).toMatch(/stale info/);
    expect(run(earlier, MARK).stdout).toBe(first); // neither refused block moved or deleted the mark

    // A fetch brings the later agent's commit into the earlier clone. The lease still names the earlier save, so git still refuses.
    ok(earlier, FETCH);
    expect(run(earlier, HAS_REMOTE).stdout).toBe(second);
    expect(save(earlier).status).not.toBe(0);
    expect(cleanUp(earlier)!.status).not.toBe(0);
    expect(remoteRef(remote, taskBranch)).toBe(second);
    expect(run(earlier, MARK).stdout).toBe(first); // a refused save does not move the mark
    expect(head(earlier)).toBe(unsaved); // its commits are kept

    // When the earlier agent starts the task again, it keeps its own branch under another name and continues from the saved one.
    expect(start(earlier)).toBe("taken over by another agent");
    expect(head(earlier)).toBe(second);
    expect(git(earlier.dir, "rev-parse", `chorus-task/${TASK_A}-old-${git(earlier.dir, "rev-parse", "--short", unsaved)}`)).toBe(unsaved);
    expect(save(earlier).status).toBe(0); // nothing new, and the lease is right again

    // The agent that has the task delivers and cleans up, although it never created the temporary branch.
    deliver(later);
    expect(cleanUp(later)!.status).toBe(0);
    expect(remoteHeads(remote).split("\n").sort()).toEqual([BRANCH, BASE].sort());
    expect(subjects(remote, `refs/heads/${BASE}..refs/heads/${BRANCH}`)).toEqual(["a: more", "a: half done"]);

    // The earlier agent starts once more: the saved branch is gone, so its own branch is kept again and it begins from the idea's branch.
    expect(start(earlier)).toBe("taken over by another agent");
    expect(head(earlier)).toBe(remoteRef(remote, `refs/heads/${BRANCH}`));
    expect(run(earlier, MARK).stdout).toBe("");
  });

  it("two sessions share one clone: the second finds the task's branch in the other worktree and stops", () => {
    const { remote, clone } = scene("two-worktrees");
    const shared = clone("shared");
    const worktree = (name: string): Agent => {
      const dir = path.join(sandbox, "two-worktrees", name);
      git(shared.dir, "worktree", "add", "--quiet", "--detach", dir);
      return { dir, task: TASK_A };
    };
    const first = worktree("first");
    const second = worktree("second");
    expect(start(first)).toBe("new");
    const saved = commit(first, "a.txt", "half done\n", "a: half done");
    expect(save(first).status).toBe(0);

    // The mark belongs to the first worktree alone. The branch and the fetched state are the clone's.
    expect(run(first, MARK).stdout).toBe(saved);
    expect(run(second, MARK).stdout).toBe("");
    expect(run(second, HAS_LOCAL).stdout).toBe(saved);
    expect(worktreesWithTaskBranch(second)).toEqual([realpathSync(first.dir)]);
    expect(start(second)).toBe("in another worktree");
    expect(git(first.dir, "branch", "--show-current")).toBe(`chorus-task/${TASK_A}`);
    expect(git(second.dir, "branch", "--show-current")).toBe("");

    // Why the list is read first: the cases after it would rename the branch under the first session.
    ok(second, FETCH_PRUNE);
    expect(run(second, MARK).stdout).not.toBe(run(second, HAS_REMOTE).stdout);
    ok(second, KEEP_OLD);
    expect(git(first.dir, "branch", "--show-current")).toMatch(new RegExp(`^chorus-task/${TASK_A}-old-[0-9a-f]+$`));
    git(first.dir, "branch", "-m", `chorus-task/${TASK_A}`); // the scene's own repair

    // The first session has ended and the task is the second one's: it continues in that worktree, with that worktree's mark.
    const continued: Agent = { dir: first.dir, task: TASK_A };
    expect(start(continued)).toBe("current");
    const more = commit(continued, "a.txt", "half done\nmore\n", "a: more");
    expect(save(continued).status).toBe(0);
    expect(remoteRef(remote, `refs/heads/chorus-task/${TASK_A}`)).toBe(more);
    expect(section).toContain("If that session has ended and the task is yours, continue in its worktree.");
  });

  it("recognizes a task merging with detached HEAD, and prunes a deleted worktree", () => {
    const { clone, moveMain, remote } = scene("detach-merge");
    const first = clone("first", TASK_A);
    const dir = path.join(sandbox, "detach-merge", "second with spaces");
    git(first.dir, "worktree", "add", "--quiet", "--detach", dir);
    const second = { dir, task: TASK_A };
    expect(start(second)).toBe("new");
    commit(second, "base.txt", "task version\n", "task changes the base file");
    deliver(second);
    const updatedBase = moveMain("base.txt", "base version\n", "base changes the same file");
    ok(second, FETCH);
    ok(second, MARK_MERGING);
    ok(second, DETACH);
    expect(run(second, MERGE_BASE).status).toBe(1);
    expect(worktreesWithTaskBranch(first)).toEqual([realpathSync(second.dir)]);
    expect(start(first)).toBe("in another worktree");
    expect(start(second)).toBe("resume merge");
    expect(git(second.dir, "branch", "--show-current")).toBe("");
    expect(section).toContain("Resume step 6 here before switching branches.");
    expect(git(second.dir, "rev-parse", "MERGE_HEAD")).toBe(updatedBase);
    write(second, "base.txt", "resolved version\n");
    git(second.dir, "add", "base.txt");
    ok(second, "git commit --no-edit");
    ok(second, DELIVER);
    expect(remoteRef(remote, `refs/heads/${BRANCH}`)).toBe(head(second));
    ok(second, SWITCH);
    ok(second, CLEAR_MERGING);
    rmSync(second.dir, { recursive: true });
    ok(first, PRUNE);
    expect(worktreesWithTaskBranch(first)).toEqual([]);
    expect(start(first)).toBe("current");
  });

  it("uses the quoted base example as a literal Git branch name", () => {
    const { clone, remote } = scene("quoted-base");
    const agent = clone("worker", TASK_A);
    const base = "release/o'brien";
    git(agent.dir, "push", "origin", `HEAD:refs/heads/${base}`);
    ok(agent, FETCH_PRUNE);
    const assignment = section.match(/`(BASE='release[^`]+)`/)?.[1];
    expect(assignment).toBeDefined();
    const result = run(agent, CREATE_BRANCH, {}, { BASE: shell(agent.dir, `${assignment} && printf '%s' "$BASE"`).stdout });
    expect(result.status).toBe(0);
    expect(remoteRef(remote, `refs/heads/${BRANCH}`)).toBe(remoteRef(remote, `refs/heads/${base}`));
  });

  it("plain --force-with-lease, which the section forbids, protects nothing after a fetch", () => {
    const { remote, clone } = scene("plain-lease");
    const earlier = clone("earlier", TASK_A);
    start(earlier);
    commit(earlier, "a.txt", "half done\n", "a: half done");
    save(earlier);
    const later = clone("later", TASK_A);
    start(later);
    commit(later, "a.txt", "half done\nmore\n", "a: more");
    save(later);
    const lost = remoteRef(remote, `refs/heads/chorus-task/${TASK_A}`);
    commit(earlier, "a.txt", "half done\nanother way\n", "a: another way");
    ok(earlier, FETCH);
    git(earlier.dir, "push", "--quiet", "--force-with-lease", "origin", `HEAD:refs/heads/chorus-task/${TASK_A}`);
    expect(spawnSync("git", ["merge-base", "--is-ancestor", lost, `refs/heads/chorus-task/${TASK_A}`], { cwd: remote, env: gitEnv }).status).toBe(1);
    expect(section).toContain("never use `--force-with-lease` without the commit");
  });

  it("the same agent saves, delivers, cleans up, saves a fix and delivers again; no temporary branch is left on the remote", () => {
    const { remote, clone } = scene("fix-after-delivery");
    const taskBranch = `refs/heads/chorus-task/${TASK_A}`;
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    expect(cleanUp(a)).toBeNull(); // nothing was saved, so there is nothing to delete
    commit(a, "a.txt", "one\n", "a: first");
    expect(save(a).status).toBe(0);
    commit(a, "a.txt", "one\ntwo\n", "a: second");
    expect(save(a).status).toBe(0); // a later save: the lease names the first one

    // Another task delivers first, so a's rebase rewrites its commits. The save after it needs the force, and the lease allows it.
    commit(b, "b.txt", "from b\n", "b: first");
    deliver(b);
    ok(a, FETCH);
    ok(a, REBASE);
    expect(save(a).status).toBe(0);
    expect(remoteRef(remote, taskBranch)).toBe(head(a));
    expect(deliver(a)).toBe(1);
    expect(cleanUp(a)!.status).toBe(0);
    expect(run(a, MARK).stdout).toBe("");
    expect(remoteHeads(remote).split("\n").sort()).toEqual([BRANCH, BASE].sort());

    // The review asks for a fix.
    expect(start(a)).toBe("current");
    expect(head(a)).toBe(remoteRef(remote, `refs/heads/${BRANCH}`));
    const fix = commit(a, "a.txt", "one\ntwo\nthree\n", "a: fix after review");
    expect(save(a).status).toBe(0);
    expect(remoteRef(remote, taskBranch)).toBe(fix);
    expect(deliver(a)).toBe(1);
    expect(cleanUp(a)!.status).toBe(0);
    expect(remoteHeads(remote).split("\n").sort()).toEqual([BRANCH, BASE].sort());
    expect(subjects(remote, `refs/heads/${BASE}..refs/heads/${BRANCH}`)).toEqual(["a: fix after review", "a: second", "a: first", "b: first"]);
    // The earlier commits were not rewritten by the fix.
    expect(git(remote, "rev-parse", `refs/heads/${BRANCH}~1`)).toBe(git(a.dir, "rev-parse", "HEAD~1"));
  });

  it("deleting the temporary branch without its mark blocks the next save", () => {
    const { clone } = scene("mark-left");
    const a = clone("a", TASK_A);
    start(a);
    commit(a, "a.txt", "one\n", "a: first");
    save(a);
    deliver(a);
    ok(a, DELETE_SAVED); // only the first command of the block, so the mark stays
    commit(a, "a.txt", "one\ntwo\n", "a: fix");
    const refused = save(a);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/stale info/);
    ok(a, CLEAR_MARK);
    expect(save(a).status).toBe(0);
  });

  it("one task's commits are listed by their Chorus-Task line, also when the line was written by hand", () => {
    const { clone } = scene("listing");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    const first = commit(a, "a.txt", "one\n", "a: first");
    // An older git has no --trailer: the agent ends the message with the line itself, next to the project's own trailer.
    write(a, "a.txt", "one\ntwo\n");
    git(a.dir, "add", "-A");
    git(a.dir, "commit", "--quiet", "-m", `a: second\n\nLonger text.\n\nReviewed-by: Someone <someone@example.invalid>\nChorus-Task: ${TASK_A}`);
    const second = head(a);
    deliver(a);
    commit(b, "b.txt", "from b\n", "b: first");
    deliver(b);
    ok(a, FETCH);

    const short = (commitId: string) => git(a.dir, "rev-parse", "--short", commitId);
    expect(ok(a, MY_COMMITS).split("\n")).toEqual([`${short(second)} a: second`, `${short(first)} a: first`]);
    const all = ok(a, ALL_COMMITS).split("\n").filter(Boolean);
    expect(all).toEqual([
      expect.stringMatching(new RegExp(`^[0-9a-f]+ b: first ${TASK_B}$`)),
      `${short(second)} a: second ${TASK_A}`,
      `${short(first)} a: first ${TASK_A}`,
    ]);
    // The project's own trailer stays, before the task's line.
    expect(git(a.dir, "log", "-1", "--format=%(trailers:only,unfold)", second)).toBe(
      `Reviewed-by: Someone <someone@example.invalid>\nChorus-Task: ${TASK_A}`,
    );
  });

  it("a conflict with main is detected without changing a file, and main is merged in without a Chorus-Task line", () => {
    const { remote, clone, moveMain } = scene("conflict-with-main");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    commit(a, "base.txt", "line one\nline two from a\nline three\n", "a: change line two");
    deliver(a);

    // Main moves without a conflict.
    moveMain("other.txt", "other work\n", "main: other work");
    ok(a, FETCH);
    expect(run(a, CONFLICTS_WITH_BASE).status).toBe(0);
    // The check for an older git: git reports no conflict, and the try is undone.
    ok(a, DETACH);
    expect(run(a, TRY_MERGE).status).toBe(0);
    ok(a, "git merge --abort");
    expect(git(a.dir, "status", "--porcelain")).toBe("");
    expect(head(a)).toBe(remoteRef(remote, `refs/heads/${BRANCH}`));
    ok(a, SWITCH);
    expect(section).toContain("In both cases without a conflict, go back to your task's branch.");

    // Main changes the same line.
    moveMain("base.txt", "line one\nline two from main\nline three\n", "main: change line two");
    ok(a, FETCH);
    const before = head(a);
    const check = run(a, CONFLICTS_WITH_BASE);
    expect(check.status).toBe(1);
    expect(check.stdout).toMatch(/CONFLICT/);
    expect(head(a)).toBe(before);
    expect(git(a.dir, "status", "--porcelain")).toBe("");

    // a merges main in. Before it can push, b delivers.
    ok(a, DETACH);
    expect(run(a, MERGE_BASE).status).not.toBe(0);
    write(a, "base.txt", "line one\nline two from a and main\nline three\n");
    git(a.dir, "add", "base.txt");
    ok(a, "git commit --no-edit");
    const droppedMerge = head(a);
    commit(b, "b.txt", "from b\n", "b: first");
    deliver(b);
    expect(run(a, DELIVER).status).not.toBe(0);

    // a begins the step again on the new state. The first merge is dropped.
    ok(a, FETCH);
    expect(run(a, CONFLICTS_WITH_BASE).status).toBe(1);
    ok(a, DETACH);
    // The older check names the same conflict. The agent is in the merge already and goes on from there.
    const tried = run(a, TRY_MERGE);
    expect(tried.status).not.toBe(0);
    expect(tried.stdout).toMatch(/CONFLICT/);
    expect(section).toContain("If git names conflicts, you are in the merge already: go on with fixing them as above.");
    write(a, "base.txt", "line one\nline two from a and main\nline three\n");
    git(a.dir, "add", "base.txt");
    ok(a, "git commit --no-edit");
    ok(a, DELIVER);
    ok(a, SWITCH);

    const merged = remoteRef(remote, `refs/heads/${BRANCH}`);
    expect(git(remote, "rev-list", "--parents", "-1", merged).split(" ")).toHaveLength(3); // a merge commit
    expect(git(remote, "log", "-1", "--format=%(trailers:key=Chorus-Task,valueonly)", merged)).toBe("");
    expect(spawnSync("git", ["merge-base", "--is-ancestor", droppedMerge, merged], { cwd: a.dir, env: gitEnv }).status).toBe(1);
    expect(spawnSync("git", ["merge-base", "--is-ancestor", `refs/heads/${BASE}`, merged], { cwd: remote, env: gitEnv }).status).toBe(0);
    ok(a, FETCH);
    expect(run(a, CONFLICTS_WITH_BASE).status).toBe(0);
    // The merge is not listed as work of a task, and the tasks' commits still are.
    expect(ok(a, ALL_COMMITS).split("\n").filter(Boolean)).toEqual([
      expect.stringMatching(/^[0-9a-f]+ Merge remote-tracking branch 'origin\/main' into HEAD $/),
      expect.stringMatching(new RegExp(`^[0-9a-f]+ b: first ${TASK_B}$`)),
      expect.stringMatching(new RegExp(`^[0-9a-f]+ a: change line two ${TASK_A}$`)),
    ]);

    // A task that started before the merge delivers afterwards: only its own commit is replayed.
    commit(b, "b.txt", "from b\nmore\n", "b: second");
    expect(deliver(b)).toBe(1);
    expect(git(remote, "rev-parse", `refs/heads/${BRANCH}~1`)).toBe(merged);
  });

  it("an agent without a task branch merges main in without a conflict, and git finishes that merge by itself", () => {
    const { remote, clone, moveMain } = scene("merge-without-conflict");
    const a = clone("a", TASK_A);
    start(a);
    commit(a, "a.txt", "one\n", "a: first");
    deliver(a);
    const newMain = moveMain("other.txt", "other work\n", "main: other work");

    // The idea's assigned agent brings the branch up to date before the final review. It has no task of its own here.
    const owner = clone("owner");
    ok(owner, FETCH);
    expect(run(owner, CONFLICTS_WITH_BASE).status).toBe(0);
    ok(owner, DETACH);
    ok(owner, MERGE_BASE);
    expect(git(owner.dir, "status", "--porcelain")).toBe("");
    expect(run(owner, "git commit --no-edit").status).not.toBe(0); // nothing is left to commit
    expect(section).toContain("git finishes the merge by itself: leave out `git commit`.");
    ok(owner, DELIVER);
    const merged = remoteRef(remote, `refs/heads/${BRANCH}`);
    expect(git(remote, "rev-list", "--parents", "-1", merged).split(" ")).toHaveLength(3);
    expect(spawnSync("git", ["merge-base", "--is-ancestor", newMain, merged], { cwd: remote, env: gitEnv }).status).toBe(0);
    expect(git(remote, "log", "-1", "--format=%(trailers:key=Chorus-Task,valueonly)", merged)).toBe("");
    expect(git(owner.dir, "branch", "--list", "chorus-task/*")).toBe("");
    expect(section).toContain("Afterwards go back to your task's branch, if you have one, with `git switch \"$TASK_BRANCH\"`.");

    // Now the branch has all of main. The check for an older git says so, and there is no merge to undo.
    ok(owner, FETCH);
    ok(owner, DETACH);
    const again = run(owner, TRY_MERGE);
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/Already up to date/);
    expect(run(owner, "git merge --abort").status).not.toBe(0);
    expect(section).toContain('If git says "Already up to date", there is nothing to merge and nothing to undo.');
  });

  it("a save in the middle of step 6 saves the task's branch, not the idea's branch that the agent is on", () => {
    const { remote, clone, moveMain } = scene("save-in-step-6");
    const a = clone("a", TASK_A);
    const b = clone("b", TASK_B);
    start(a);
    start(b);
    commit(b, "base.txt", "line one\nline two from b\nline three\n", "b: change line two");
    deliver(b);
    commit(a, "a.txt", "half done\n", "a: half done");
    expect(save(a).status).toBe(0);
    const more = commit(a, "a.txt", "half done\nmore\n", "a: more, not saved yet");

    // a merges main in and stops at a conflict. It is on the idea's branch now, not on its task's branch.
    moveMain("base.txt", "line one\nline two from main\nline three\n", "main: change line two");
    ok(a, FETCH);
    ok(a, DETACH);
    expect(run(a, MERGE_BASE).status).not.toBe(0);
    const ideaBranch = remoteRef(remote, `refs/heads/${BRANCH}`);
    expect(head(a)).toBe(ideaBranch);
    expect(more).not.toBe(ideaBranch);

    // The save names the task's branch, so the temporary branch and the mark get the task's last commit.
    expect(section).toContain("The command names your task's branch, so it saves that branch also while you are on another commit, as in step 6.");
    expect(save(a).status).toBe(0);
    expect(remoteRef(remote, `refs/heads/chorus-task/${TASK_A}`)).toBe(more);
    expect(run(a, MARK).stdout).toBe(more);
    expect(remoteRef(remote, `refs/heads/${BRANCH}`)).toBe(ideaBranch);

    // The merge is still open, and the next save from the task's branch is accepted.
    expect(git(a.dir, "status", "--porcelain")).toMatch(/^UU base\.txt$/m);
    ok(a, "git merge --abort");
    ok(a, SWITCH);
    expect(head(a)).toBe(more);
    expect(save(a).status).toBe(0);
  });

  it("an agent without a task branch can't save: git refuses, and no mark is set", () => {
    const { remote, clone } = scene("save-without-task-branch");
    const a = clone("a", TASK_A);
    start(a);
    commit(a, "a.txt", "one\n", "a: first");
    deliver(a);
    const owner = clone("owner", TASK_B);
    ok(owner, FETCH);
    ok(owner, DETACH);
    expect(save(owner).status).not.toBe(0);
    expect(run(owner, MARK).stdout).toBe("");
    expect(remoteHeads(remote).split("\n").sort()).toEqual([BRANCH, BASE].sort());
  });

  it("a branch name with shell characters does no harm, because every variable is quoted", () => {
    const { remote, clone } = scene("odd-name");
    const a = clone("a", TASK_A);
    const marker = path.join(sandbox, "odd-name", "ran");
    const env = { TASK: TASK_A, BASE, BRANCH: `idea/x;touch\${IFS}${marker}`, TASK_BRANCH: `chorus-task/${TASK_A}`, SAVED: `refs/worktree/chorus-saved/${TASK_A}` };
    for (const command of [FETCH_PRUNE, CREATE_BRANCH, FETCH_PRUNE, NEW_TASK, DELIVER]) {
      expect(section).toContain(command);
      expect(shell(a.dir, command, env).status, command).toBe(0);
    }
    expect(existsSync(marker)).toBe(false);
    expect(remoteHeads(remote)).toContain(env.BRANCH);

    // The variables themselves are set in single quotes, so a value cannot run a command when it is set.
    const [block] = section.match(/^TASK='<task-uuid>'\n[\s\S]*?^SAVED=.*$/m)!;
    const name = `idea/$(touch\${IFS}${marker})\`touch\${IFS}${marker}\``;
    const setVariables = (text: string) => shell(a.dir, `${text.replace("<delivery.branch>", name)}\nprintf %s "$BRANCH"`);
    expect(setVariables(block)).toMatchObject({ status: 0, stdout: name });
    expect(existsSync(marker)).toBe(false);
    setVariables(block.replace("'<delivery.branch>'", '"<delivery.branch>"'));
    expect(existsSync(marker)).toBe(true); // in double quotes it would have run
  });

  describe("a merge that nobody reported", () => {
    /** A is delivered, B has a commit of its own, and then the pull request is merged as one commit and its branch deleted. `gh` answers for the host. */
    function mergedScene(name: string, answer: string) {
      const { remote, clone, moveMain } = scene(name);
      const a = clone("a", TASK_A);
      start(a);
      commit(a, "a.txt", "from a\n", "a: first");
      deliver(a);
      const b = clone("b", TASK_B);
      start(b);
      commit(b, "b.txt", "from b\n", "b: first");
      const mergedHead = remoteRef(remote, `refs/heads/${BRANCH}`);
      moveMain("a.txt", "from a\n", "Idea (#1)");
      git(remote, "update-ref", "-d", `refs/heads/${BRANCH}`);

      const bin = path.join(sandbox, name, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n[ "$3" = "https://git.example/acme/web/pull/1" ] && ${answer}\n`, { mode: 0o755 });
      const isMerged = (agent: Agent) =>
        run(agent, PR_STATE, { pullRequestUrl: "https://git.example/acme/web/pull/1" }, { PATH: `${bin}:${gitEnv.PATH}` }).stdout === "MERGED";
      return { remote, b, c: clone("c", "33333333-3333-4333-8333-333333333333"), mergedHead, isMerged };
    }

    it("without the check, a later task would create the merged branch again", () => {
      const { remote, c } = mergedScene("unreported-without-check", "echo MERGED");
      expect(start(c)).toBe("new");
      expect(remoteHeads(remote).split("\n")).toContain(BRANCH);
    });

    it("a later task sees it before step 1 and works on a branch of its own", () => {
      const { remote, c, isMerged } = mergedScene("unreported-before-start", "echo MERGED");
      expect(section.indexOf(PR_STATE)).toBeLessThan(section.indexOf("### 1. Start\n"));
      if (!isMerged(c)) start(c);
      expect(remoteHeads(remote)).toBe(BASE);
    });

    it("a task that had started sees it before the push, and takes only its own commits along", () => {
      const { remote, b, mergedHead, isMerged } = mergedScene("unreported-before-push", "echo MERGED");
      const deliverStep = section.slice(section.indexOf("### 4. Deliver\n"), section.indexOf("### 5. Pull request\n"));
      expect(deliverStep.indexOf("Check again that the pull request is not merged")).toBeGreaterThan(-1);
      expect(deliverStep.indexOf("Check again that the pull request is not merged")).toBeLessThan(deliverStep.indexOf(DELIVER));
      ok(b, FETCH);
      ok(b, REBASE);
      if (!isMerged(b)) ok(b, DELIVER);
      git(b.dir, "switch", "--quiet", "-c", "own", "--no-track", "origin/main");
      git(b.dir, "cherry-pick", `${mergedHead}..chorus-task/${TASK_B}`);
      git(b.dir, "push", "--quiet", "origin", "own");
      expect(subjects(b.dir, "origin/main..own")).toEqual(["b: first"]);
      expect(remoteHeads(remote).split("\n").sort()).toEqual([BASE, "own"]);
    });

    it("goes on as before when the state can't be read", () => {
      const { c, isMerged } = mergedScene("unreported-unreadable", "exit 1");
      expect(isMerged(c)).toBe(false);
      expect(start(c)).toBe("new");
    });
  });

  it("every git command of the section was run by a test above", () => {
    expect(section.startsWith("\n")).toBe(true);
    const spans = [...section.matchAll(/`(git [^`\n]+)`/g)].map((match) => match[1]);
    const lines = [...section.matchAll(/^\s*(git .+)$/gm)].map((match) => match[1]);
    // Named in a sentence, not commands to run.
    const named = new Set(["git add", "git commit"]);
    const inSection = new Set([...spans, ...lines].filter((command) => !named.has(command)));
    expect(inSection.size).toBeGreaterThan(25);
    expect([...inSection].filter((command) => !used.has(command))).toEqual([]);
  });
});
