"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUpRight, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChorusLink } from "@/components/chorus-link";
import { AwaitedList, SetCard, useAwaitedCount } from "@/components/task-sets/set-parts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ideaSetsPath } from "@/lib/idea-panel-tab";
import { clientLogger } from "@/lib/logger-client";
import { OUTLINE_BUTTON_COLORS } from "@/lib/outline-button-colors";
import { BLOCKED_TEXT, type TaskBlock } from "@/lib/task-block";
import type { TaskBlocker } from "@/services/task.service";
import type { TaskSetOfTask } from "@/services/task-set-view.service";
import { forceMoveTaskToColumnAction } from "./actions";
import { BlockerList } from "./blocker-list";
import { TaskBlockFacts } from "./task-block-facts";

export interface BlockedStart {
  taskUuid: string;
  expectedStatus: string;
  title: string;
  blockers: TaskBlocker[];
  block?: TaskBlock | null;
  /** The task's set waits for the sets before it. Starting anyway is not offered then: a person lets the set start on the idea's page. */
  set?: TaskSetOfTask | null;
}

/** What a waiting set adds to the dialog: the set, what it waits for, and where a person can let it start. */
function WaitingSet({ taskSet: { set } }: { taskSet: TaskSetOfTask }) {
  const t = useTranslations("taskSets");
  const countOf = useAwaitedCount();
  // The time that "3 h ago" is counted from: when the dialog opened.
  const [now] = useState(() => Date.now());
  const heading = t("blocked.waitsFor", { position: set.position, items: countOf(set.waitingFor) });
  return (
    <>
      <SetCard set={set} className="border-0">
        <p className="text-xs font-medium leading-[18px] text-foreground">{heading}</p>
        <AwaitedList waitingFor={set.waitingFor} position={set.position} now={now} label={heading} />
      </SetCard>
      <p className="text-sm text-muted-foreground">{t("blocked.hint")}</p>
    </>
  );
}

/**
 * Shown when a manual block, unfinished tasks, a waiting set or several of them stop a start. The user can start the task
 * anyway, unless its set waits.
 */
export function DependencyBlockedDialog({ blocked, onClose, onForced, onStatusChanged }: {
  blocked: BlockedStart | null;
  onClose: () => void;
  onForced: () => void;
  onStatusChanged: () => void;
}) {
  const t = useTranslations();
  const [forceMoving, setForceMoving] = useState(false);
  const messageKey = !blocked?.block ? "startBlockedDependencies" : blocked.blockers.length ? "startBlockedBoth" : "startBlockedFlag";
  const taskSet = blocked?.set ?? null;
  const idea = taskSet?.idea;

  const handleForceMove = async () => {
    if (!blocked) return;
    setForceMoving(true);
    try {
      const result = await forceMoveTaskToColumnAction(blocked.taskUuid, "in_progress", blocked.expectedStatus);
      if (!result.success && "reason" in result && result.reason === "statusChanged") {
        toast.error(t("tasks.statusChanged"));
        onClose();
        onStatusChanged();
        return;
      }
      if (!result.success) throw new Error(result.error);
      if ("needsAssignee" in result && result.needsAssignee) toast.info(t("openItemsPreserved" in result && result.openItemsPreserved ? "tasks.needsAssigneeWithOpenItems" : "tasks.needsAssignee"));
      onClose();
      onForced();
    } catch (error) {
      toast.error(t("common.genericError"));
      clientLogger.error("Failed to force move task:", error);
    } finally {
      setForceMoving(false);
    }
  };

  return (
    <Dialog open={blocked !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto rounded-2xl bg-card sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className={`h-5 w-5 ${BLOCKED_TEXT}`} />
            {t(taskSet ? "taskSets.blocked.title" : "tasks.manualStartBlocked")}
          </DialogTitle>
          <DialogDescription>
            {blocked && (taskSet ? (
              <>
                {t(blocked.blockers.length ? "taskSets.blocked.both" : "taskSets.blocked.set", { task: blocked.title, position: taskSet.set.position, title: taskSet.set.title })}
                {blocked.block && <> {t("taskSets.blocked.alsoFlag")}</>}
              </>
            ) : t(`tasks.${messageKey}`, { task: blocked.title, count: blocked.blockers.length }))}
          </DialogDescription>
        </DialogHeader>

        {blocked?.block && (
          <div className="rounded-lg bg-background p-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t("tasks.block.title")}</p>
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground">{blocked.block.reason}</p>
              <TaskBlockFacts block={blocked.block} />
            </div>
          </div>
        )}
        {!!blocked?.blockers.length && <BlockerList blockers={blocked.blockers} />}
        {blocked && taskSet && <WaitingSet key={blocked.taskUuid} taskSet={taskSet} />}

        {taskSet ? (
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {t("common.close")}
            </Button>
            {idea && (
              <Button asChild>
                <ChorusLink href={ideaSetsPath(`/projects/${idea.projectUuid}`, idea.uuid)} onClick={onClose}>
                  <ArrowUpRight aria-hidden="true" />{t("taskSets.blocked.openIdea")}
                </ChorusLink>
              </Button>
            )}
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="outline"
              className={OUTLINE_BUTTON_COLORS.warning}
              onClick={handleForceMove}
              disabled={forceMoving}
            >
              {forceMoving ? t("common.processing") : t("tasks.manualStartAnyway")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
