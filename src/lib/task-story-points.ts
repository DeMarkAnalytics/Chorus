export const TASK_STORY_POINTS_MIN = 0;
export const TASK_STORY_POINTS_MAX = 1000;
/** The unit and the limits, for the text that describes a story-points field. */
export const TASK_STORY_POINTS_UNIT = `agent hours, ${TASK_STORY_POINTS_MIN} to ${TASK_STORY_POINTS_MAX}`;
export const TASK_STORY_POINTS_ERROR =
  `Story points must be a number between ${TASK_STORY_POINTS_MIN} and ${TASK_STORY_POINTS_MAX} agent hours`;

export function isValidTaskStoryPoints(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isFinite(value) && value >= TASK_STORY_POINTS_MIN && value <= TASK_STORY_POINTS_MAX);
}
