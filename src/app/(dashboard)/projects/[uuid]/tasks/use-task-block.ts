import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { clientLogger } from "@/lib/logger-client";
import type { TaskBlock } from "@/lib/task-block";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { readProjectTask } from "./read-project-task";

type LoadedTask = { uuid: string; status: string; block?: TaskBlock | null };

const stateOf = (task: LoadedTask | null) => ({
  taskUuid: task?.uuid,
  block: task?.block ?? null,
  isFinished: task !== null && FINISHED_TASK_STATUSES.includes(task.status),
});

/**
 * The current manual block of the task in the panel. It is read on opening and after live events,
 * because the list and DAG views pass the task as the page loaded it.
 */
export function useTaskBlock(task: LoadedTask | null, projectUuid: string) {
  const loaded = stateOf(task);
  const loadedKey = JSON.stringify(loaded);
  // The host's task can be older than this state, so it replaces the state only when it changes itself.
  const [state, setState] = useState({ ...loaded, key: loadedKey });
  if (state.key !== loadedKey) setState({ ...loaded, key: loadedKey });

  const update = useCallback((next: Partial<ReturnType<typeof stateOf>>) => {
    setState((previous) => {
      const changed = { ...previous, ...next };
      return previous.taskUuid !== next.taskUuid || JSON.stringify(previous) === JSON.stringify(changed) ? previous : changed;
    });
  }, []);

  const taskUuid = task?.uuid;
  const running = useRef<AbortController>(null);
  const read = useCallback(async () => {
    if (!taskUuid) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    try {
      const current = await readProjectTask(taskUuid, projectUuid, controller.signal);
      if (!controller.signal.aborted && typeof current !== "string") update(stateOf(current));
    } catch (error) {
      if (!controller.signal.aborted) clientLogger.error("Failed to read the task's block:", error);
    }
  }, [taskUuid, projectUuid, update]);
  useEffect(() => {
    read();
    return () => running.current?.abort();
  }, [read]);
  // An event can stand for several tasks, so its own task doesn't matter.
  useRealtimeEntityTypeEvent("task", read);

  const showSaved = (block: TaskBlock | null) => {
    running.current?.abort();
    // Leaves isFinished alone: a read may have found the task finished while the save was running.
    update({ taskUuid, block });
  };
  return { block: state.isFinished ? null : state.block, isFinished: state.isFinished, showSaved };
}
