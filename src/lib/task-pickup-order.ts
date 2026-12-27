// The one rule for the order in which an agent picks up its tasks.

export interface PickupOrderKey {
  uuid: string;
  priority: string;
  assignedAt: Date | null;
  createdAt: Date;
  queued: boolean;
}

const PRIORITY_ORDER = ["high", "medium", "low"];

function priorityRank(priority: string): number {
  const rank = PRIORITY_ORDER.indexOf(priority);
  return rank === -1 ? PRIORITY_ORDER.length : rank;
}

function compareAssignedAt(a: Date | null, b: Date | null): number {
  if (a && b) return a.getTime() - b.getTime();
  return Number(a === null) - Number(b === null);
}

/** Queued first, then priority, then the task assigned first. Creation time and UUID break ties. */
export function comparePickupOrder(a: PickupOrderKey, b: PickupOrderKey): number {
  return (
    Number(b.queued) - Number(a.queued) ||
    priorityRank(a.priority) - priorityRank(b.priority) ||
    compareAssignedAt(a.assignedAt, b.assignedAt) ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.uuid < b.uuid ? -1 : Number(a.uuid > b.uuid))
  );
}
