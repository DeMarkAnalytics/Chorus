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

/** Why a name can't be an idea's branch. Stricter than for a recorded branch, because agents put it in shell commands. */
export function ideaBranchNameProblem(name: string): "characters" | "invalid" | null {
  if (/[^A-Za-z0-9._/-]/.test(name)) return "characters";
  return isValidBranchName(name) ? null : "invalid";
}
