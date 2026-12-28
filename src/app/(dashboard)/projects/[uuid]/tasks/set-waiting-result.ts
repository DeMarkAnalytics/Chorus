// What a status action answers when the task's set waits: the text, and what the "can't start yet" dialog shows.
import { getTranslations } from "next-intl/server";
import logger from "@/lib/logger";
import type { TaskBlock } from "@/lib/task-block";
import type { TaskBlocker } from "@/services/task.service";
import type { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import { getTaskSetOfTask, type TaskSetOfTask } from "@/services/task-set-view.service";
import type { AuthContext } from "@/types/auth";

export interface SetWaitingResult {
  success: false;
  error: string;
  blocked?: true;
  /** The task's other unfinished dependencies. A task that the set waits for is not repeated here. */
  blockers?: TaskBlocker[];
  block?: TaskBlock;
  /** The task's set with what it waits for, as the task panel shows it. */
  setWaiting?: TaskSetOfTask;
}

/** The caller has checked access to the task. Without the set's details, for example when the set stopped waiting meanwhile, only the text is answered. */
export async function setWaitingResult(auth: AuthContext, taskUuid: string, { refusal }: TaskSetWaitingError): Promise<SetWaitingResult> {
  const t = await getTranslations("tasks");
  const failure = { success: false as const, error: t("setWaiting", { position: refusal.set.position }) };
  const setWaiting = await getTaskSetOfTask(auth, taskUuid).catch((err) => {
    logger.warn({ err, taskUuid }, "Could not load the set of a task whose start was refused");
    return null;
  });
  if (!setWaiting?.waits) return failure;
  return { ...failure, blocked: true, blockers: refusal.blockers, ...(refusal.block && { block: refusal.block }), setWaiting };
}
