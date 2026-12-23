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

/** The visible links whose task still blocks. */
export function unresolvedTaskLinks<T extends { status: string }>(links: readonly (T | HiddenTaskLink)[]): T[] {
  return visibleTaskLinks(links).filter((link) => !FINISHED_TASK_STATUSES.includes(link.status));
}
