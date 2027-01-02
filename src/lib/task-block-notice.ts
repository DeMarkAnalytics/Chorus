import { oneLine } from "./one-line";

export type TaskBlockNoticeAction = "task_waits_for_you" | "task_unblocked";

export interface TaskBlockNotice {
  reason: string;
  until?: string;
  hasDependencies?: boolean;
  expired?: boolean;
  waitingForSet?: boolean;
}

// These two actions store display data in Notification.message.
export function readTaskBlockNotice(action: string | undefined, message: string | undefined): TaskBlockNotice | null {
  if ((action !== "task_waits_for_you" && action !== "task_unblocked") || !message) return null;
  try {
    const notice = JSON.parse(message) as Partial<TaskBlockNotice> | null;
    if (typeof notice?.reason !== "string") return null;
    return {
      reason: oneLine(notice.reason),
      until: typeof notice.until === "string" ? notice.until : undefined,
      hasDependencies: typeof notice.hasDependencies === "boolean" ? notice.hasDependencies : undefined,
      expired: notice.expired === true,
      waitingForSet: notice.waitingForSet === true,
    };
  } catch {
    return null;
  }
}
