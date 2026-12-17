// Client twin of PROJECT_IN_GROUP_ORDER (project-group.service.ts); keep the two in step.
export interface ProjectOrderKey { sortOrder: number | null; updatedAt: string | Date }

// NULL sortOrder (never positioned) first, then newest first. A tie keeps the input order, which the API
// already gives as updatedAt desc, id asc.
export function compareProjectsInGroup(a: ProjectOrderKey, b: ProjectOrderKey): number {
  // Positions are dense from 0, so -1 sorts an unpositioned project ahead of every positioned one.
  return (a.sortOrder ?? -1) - (b.sortOrder ?? -1) || byRecency(a, b);
}

const byRecency = (a: ProjectOrderKey, b: ProjectOrderKey) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();

// The uuid a drop at `index` follows: null for the first slot, else the item above it (index clamped to the list).
export function afterUuidAt(list: readonly { uuid: string }[], index: number): string | null {
  const slot = Math.min(index, list.length);
  return slot === 0 ? null : list[slot - 1].uuid;
}
