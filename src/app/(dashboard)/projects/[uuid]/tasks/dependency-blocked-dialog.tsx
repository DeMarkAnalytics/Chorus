"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { clientLogger } from "@/lib/logger-client";
import { BLOCKED_TEXT, type TaskBlock } from "@/lib/task-block";
import type { TaskBlocker } from "@/services/task.service";
import { forceMoveTaskToColumnAction } from "./actions";
import { BlockerList } from "./blocker-list";
import { TaskBlockFacts } from "./task-block-facts";

export interface BlockedStart {
  taskUuid: string;
  expectedStatus: string;
  title: string;
  blockers: TaskBlocker[];
  block?: TaskBlock | null;
}

/** Shown when a manual block, unfinished tasks or both stop a start. The user can start the task anyway. */
export function DependencyBlockedDialog({ blocked, onClose, onForced, onStatusChanged }: {
  blocked: BlockedStart | null;
  onClose: () => void;
  onForced: () => void;
  onStatusChanged: () => void;
}) {
  const t = useTranslations();
  const [forceMoving, setForceMoving] = useState(false);
  const messageKey = !blocked?.block ? "startBlockedDependencies" : blocked.blockers.length ? "startBlockedBoth" : "startBlockedFlag";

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
      <DialogContent className="rounded-2xl bg-card sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className={`h-5 w-5 ${BLOCKED_TEXT}`} />
            {t("tasks.manualStartBlocked")}
          </DialogTitle>
          <DialogDescription>
            {blocked && t(`tasks.${messageKey}`, { task: blocked.title, count: blocked.blockers.length })}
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

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            className="bg-[#E65100] hover:bg-[#BF4400] text-white"
            onClick={handleForceMove}
            disabled={forceMoving}
          >
            {forceMoving ? t("common.processing") : t("tasks.manualStartAnyway")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
