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
