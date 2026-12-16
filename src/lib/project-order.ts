// Client twin of PROJECT_IN_GROUP_ORDER (project-group.service.ts); keep the two in step.
export interface ProjectOrderKey { sortOrder: number | null; updatedAt: string | Date }

// NULL sortOrder (never positioned) first, then newest first. A tie keeps the input order, which the API
// already gives as updatedAt desc, id asc.
export function compareProjectsInGroup(a: ProjectOrderKey, b: ProjectOrderKey): number {
  if (a.sortOrder === null || b.sortOrder === null) {
    if (a.sortOrder === b.sortOrder) return byRecency(a, b);
    return a.sortOrder === null ? -1 : 1;
  }
  return a.sortOrder - b.sortOrder || byRecency(a, b);
}

const byRecency = (a: ProjectOrderKey, b: ProjectOrderKey) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
