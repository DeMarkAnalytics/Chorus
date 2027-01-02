import { hiddenDependencyHint, visibleUnresolvedLinks } from "@/lib/task-links";
import type { TaskResponse } from "@/services/task.service";

/** The compact answer of the claim and assign tools, with hints about unfinished linked tasks. */
export function claimedTaskAnswer(fullTask: TaskResponse | null, wording: { proceed: string; finish: string }): Record<string, unknown> {
  // Build compact response with only essential fields
  const compact: Record<string, unknown> = {
    uuid: fullTask?.uuid,
    title: fullTask?.title,
    description: fullTask?.description,
    status: fullTask?.status,
    acceptanceCriteriaItems: fullTask?.acceptanceCriteriaItems?.length
      ? fullTask.acceptanceCriteriaItems
      : undefined,
    dependsOn: fullTask?.dependsOn?.length ? fullTask.dependsOn : undefined,
    dependedBy: fullTask?.dependedBy?.length ? fullTask.dependedBy : undefined,
  };

  // Build blocking hints
  const hints: string[] = [];
  if (fullTask?.block) {
    compact.block = fullTask.block;
    hints.push("This task is blocked. Clearing the flag wakes its assigned agent. A person can also wake the agent by choosing Start anyway when only the flag blocks the task.");
  }
  if (fullTask?.dependsOn?.length) {
    const unresolved = visibleUnresolvedLinks(fullTask.dependsOn);
    if (unresolved.length > 0) {
      const names = unresolved.map((d) => `"${d.title}" (${d.status})`).join(", ");
      hints.push(`⚠ BLOCKED: This task depends on unfinished tasks: ${names}. They must be verified to done by an admin or human before ${wording.proceed}.`);
    }
  }
  const hiddenHint = hiddenDependencyHint(fullTask?.dependsOn ?? []);
  if (hiddenHint) hints.push(hiddenHint);
  if (fullTask?.dependedBy?.length) {
    const waiting = visibleUnresolvedLinks(fullTask.dependedBy);
    if (waiting.length > 0) {
      const names = waiting.map((d) => `"${d.title}"`).join(", ");
      hints.push(`IMPORTANT: Downstream tasks are waiting on this one: ${names}. ${wording.finish}, an admin or human must verify this task to done to unblock them.`);
    }
  }

  if (hints.length > 0) {
    compact._hints = hints;
  }

  return compact;
}
