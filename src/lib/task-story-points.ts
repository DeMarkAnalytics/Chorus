export const TASK_STORY_POINTS_MIN = 0;
export const TASK_STORY_POINTS_MAX = 1000;
/** The unit and the limits, for the text that describes a story-points field. */
export const TASK_STORY_POINTS_HINT = `agent hours, ${TASK_STORY_POINTS_MIN} to ${TASK_STORY_POINTS_MAX}`;
/** The limits as the end of a sentence: "… must be between 0 and 1000 agent hours". */
export const TASK_STORY_POINTS_RANGE = `between ${TASK_STORY_POINTS_MIN} and ${TASK_STORY_POINTS_MAX} agent hours`;
export const TASK_STORY_POINTS_ERROR = `Story points must be a number ${TASK_STORY_POINTS_RANGE}`;

export function isValidTaskStoryPoints(value: unknown): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isFinite(value) && value >= TASK_STORY_POINTS_MIN && value <= TASK_STORY_POINTS_MAX);
}

/** The hours of a set of tasks as one total, without the digits that binary floating point adds to a sum: 0.1 + 0.2 is 0.3. */
export function totalTaskStoryPoints(tasks: Iterable<{ storyPoints?: number | null }>): number {
  let total = 0;
  for (const { storyPoints } of tasks) total += storyPoints || 0;
  return Number(total.toPrecision(12));
}
