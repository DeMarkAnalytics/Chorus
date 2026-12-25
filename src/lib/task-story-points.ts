export const TASK_STORY_POINTS_ERROR = "Story points must be a number between 0 and 1000 agent hours";

export function isValidTaskStoryPoints(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1000);
}
