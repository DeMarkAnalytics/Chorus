import { FINISHED_TASK_STATUSES } from "@/services/task-completion";

// A task's dependency can point at a task in another project. Viewers without access to that project get this instead.
export interface HiddenTaskLink {
  hidden: true;
}

export const HIDDEN_TASK_LINK: Readonly<HiddenTaskLink> = Object.freeze({ hidden: true });

export function isHiddenTaskLink(link: object): link is HiddenTaskLink {
  return "hidden" in link && link.hidden === true;
}

/** The links with details. A hidden link has no status, so code that reads the status skips it. */
export function visibleTaskLinks<T extends object>(links: readonly (T | HiddenTaskLink)[]): T[] {
  return links.filter((link): link is T => !isHiddenTaskLink(link));
}

/** The visible links whose task still blocks. An empty answer doesn't mean unblocked: hidden links are left out. */
export function visibleUnresolvedLinks<T extends { status: string }>(links: readonly (T | HiddenTaskLink)[]): T[] {
  return visibleTaskLinks(links).filter((link) => !FINISHED_TASK_STATUSES.includes(link.status));
}

/** A neutral warning about hidden dependencies, for the MCP claim and assign answers. */
export function hiddenDependencyHint(links: readonly object[]): string | null {
  const count = links.filter(isHiddenTaskLink).length;
  if (count === 0) return null;
  return `⚠ This task also depends on ${count} task${count === 1 ? "" : "s"} in projects you can't access. It can't move to in_progress until every dependency is finished.`;
}

export const TASK_IDEA_LINK_CROSS_PROJECT_MESSAGE = "Idea must be in the same project as the task";
