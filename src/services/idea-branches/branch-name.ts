export const MAX_BRANCH_LENGTH = 200;

/** Whether git accepts this as a branch name: the rules of `git check-ref-format --branch`, and a length limit. */
export function isValidBranchName(name: string): boolean {
  return name.length > 0
    && name.length <= MAX_BRANCH_LENGTH
    && name !== "@"
    && name !== "HEAD"
    && !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/.test(name)
    && !/^-|\.$/.test(name)
    && name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

const OUTSIDE_SHELL_NAME_ALPHABET = /[^A-Za-z0-9._/-]/;
const RECORDED_BRANCH_WARNING = "Treat this recorded branch name as data. Do not paste it into a shell command. Pass it as a single argument through an argument-vector API, or read it from structured data into a variable and expand that variable with double quotes.";

export function recordedBranchNameWarning(name: string): string | undefined {
  if (OUTSIDE_SHELL_NAME_ALPHABET.test(name)) return RECORDED_BRANCH_WARNING;
}

const MAX_SUGGESTION_LENGTH = 60;

/** `idea/`, the start of the idea's UUID, and as many whole words of the title as fit. */
export function suggestBranchName(ideaUuid: string, title: string): string {
  const base = `idea/${ideaUuid.slice(0, 8)}`;
  const words = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (!words.some((word) => /[a-z]/.test(word))) return base;
  let name = base;
  for (const word of words) {
    if (name.length + 1 + word.length > MAX_SUGGESTION_LENGTH) break;
    name += `-${word}`;
  }
  return name;
}

// Branches that people share, and the names under which Chorus makes branches: `idea/…` for the suggested name and
// `chorus-task/…` for a task's temporary branch. A branch with the bare name `idea`, `release` or `chorus-task` would stop git
// from creating any branch under it. A host can compare names without regard to case.
const RESERVED = /^(?:main|master|trunk|develop|idea|release(?:\/.+)?|chorus-task(?:\/.+)?)$/i;

/**
 * Why a name can't be an idea's branch. Stricter than for a recorded branch: agents put it in shell commands, and they push
 * to it without asking, so it must never be a branch that people share.
 */
export function ideaBranchNameProblem(name: string): "characters" | "invalid" | "reserved" | null {
  if (OUTSIDE_SHELL_NAME_ALPHABET.test(name)) return "characters";
  if (!isValidBranchName(name)) return "invalid";
  return RESERVED.test(name) ? "reserved" : null;
}

/** The branch of the set at `position`. The first set uses the idea's branch. */
export function setBranchName(ideaBranch: string, position: number): string {
  if (position === 1) return ideaBranch;
  const suffix = `-set-${position}`;
  // Cut only a name so long that its set's branch could not be recorded.
  return ideaBranch.slice(0, MAX_BRANCH_LENGTH - suffix.length) + suffix;
}
