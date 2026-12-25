import { ApiError } from "@/lib/api-handler";
import { isValidTaskStoryPoints, TASK_STORY_POINTS_ERROR } from "@/lib/task-story-points";

/**
 * Refuses story points a caller sends for a task or a task draft. Leaving them out is fine.
 * Call it on input only: a stored draft or schedule template must still become a task, so approval and
 * `createTaskInTx` (which a scheduled run calls) do not check.
 */
export function assertTaskStoryPoints(storyPoints: unknown) {
  if (storyPoints !== undefined && !isValidTaskStoryPoints(storyPoints)) {
    throw new ApiError("VALIDATION_ERROR", TASK_STORY_POINTS_ERROR, 422, { storyPoints: TASK_STORY_POINTS_ERROR });
  }
}
