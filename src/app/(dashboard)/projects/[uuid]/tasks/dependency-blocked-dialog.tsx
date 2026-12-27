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
import type { TaskBlock } from "@/lib/task-block";
import type { TaskBlocker } from "@/services/task.service";
import { forceMoveTaskToColumnAction } from "./actions";
import { BlockerList } from "./blocker-list";

export interface BlockedStart {
  taskUuid: string;
  blockers: TaskBlocker[];
  block?: TaskBlock | null;
}

/** Shown when a task can't start because of its dependencies. The user can start it anyway. */
export function DependencyBlockedDialog({ blocked, onClose, onForced }: {
  blocked: BlockedStart | null;
  onClose: () => void;
  onForced: () => void;
}) {
  const t = useTranslations();
  const manualBlock = blocked?.block;
  const [forceMoving, setForceMoving] = useState(false);

  const handleForceMove = async () => {
    if (!blocked) return;
    setForceMoving(true);
    try {
      const result = await forceMoveTaskToColumnAction(blocked.taskUuid, "in_progress");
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
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert className="h-5 w-5 text-[#E65100] dark:text-[#F0A050]" />
            {t(manualBlock ? "tasks.manualStartBlocked" : "tasks.dependencyBlocked")}
          </DialogTitle>
          <DialogDescription>
            {manualBlock?.reason ?? t("tasks.dependencyBlockedDescription")}
          </DialogDescription>
        </DialogHeader>

        {manualBlock?.waitingOn && <p className="text-sm">{t("tasks.manualStartWaitingOn", { name: manualBlock.waitingOn.name })}</p>}
        {manualBlock?.until && <p className="text-sm">{t("tasks.manualStartUntil", { until: new Date(manualBlock.until) })}</p>}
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
            {forceMoving ? t("common.processing") : t(manualBlock ? "tasks.manualStartAnyway" : "tasks.forceMove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
