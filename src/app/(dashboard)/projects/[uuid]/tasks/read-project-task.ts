import type { TaskResponse } from "@/services/task.service";

/**
 * Reads one task of a project through the task API, which checks access.
 *
 * - "refused": the viewer may not read the task, or it is not a task of this project.
 * - "unknown": the read failed for another reason, which may pass.
 */
export async function readProjectTask(
  taskUuid: string,
  projectUuid: string,
  signal: AbortSignal,
): Promise<TaskResponse | "refused" | "unknown"> {
  const response = await fetch(`/api/tasks/${encodeURIComponent(taskUuid)}`, { signal });
  if (response.status === 401 || response.status === 403 || response.status === 404) return "refused";
  if (!response.ok) return "unknown";
  const { data }: { data: TaskResponse } = await response.json();
  return data.uuid === taskUuid && data.project?.uuid === projectUuid ? data : "refused";
}
