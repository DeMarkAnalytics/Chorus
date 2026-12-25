"use client";

import { useTranslations } from "next-intl";
import { Monitor } from "lucide-react";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { Badge } from "@/components/ui/badge";
import { isAgentAssignee } from "@/lib/assignee-identity";
import { isHiddenTaskLink } from "@/lib/task-links";
import type { TaskBlocker } from "@/services/task.service";
import { STATUS_I18N } from "../graph/node-status";
import { HiddenTaskLine } from "./hidden-task-line";

// Blocker status badge colors
const blockerStatusColors: Record<string, string> = {
  in_progress: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#2E7D32] dark:text-[#5FD07E]",
  open: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
  to_verify: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1565C0] dark:text-[#5AA9F0]",
};

/** The unfinished tasks that keep a task from starting. */
export function BlockerList({ blockers }: { blockers: TaskBlocker[] }) {
  const t = useTranslations();
  return (
    <div className="rounded-lg bg-background p-3">
      <p className="mb-2 text-xs font-medium text-muted-foreground">
        {t("tasks.blockerList")}
      </p>
      <div className="space-y-2">
        {blockers.map((blocker, index) => isHiddenTaskLink(blocker) ? (
          <HiddenTaskLine key={`hidden-${index}`} className="border border-border bg-card" />
        ) : (
          <div
            key={blocker.uuid}
            className="flex items-center justify-between rounded-lg border border-border bg-card p-3"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">
                {blocker.title}
              </p>
              <div className="mt-1 flex items-center gap-2">
                {blocker.assignee && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    {isAgentAssignee(blocker.assignee) && (
                      <AgentAvatar
                        name={blocker.assignee.name}
                        size={16}
                        className="shrink-0 rounded-full"
                      />
                    )}
                    {blocker.assignee.name}
                  </span>
                )}
                {blocker.sessionCheckin && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Monitor className="h-3 w-3" />
                    {blocker.sessionCheckin.sessionName}
                  </span>
                )}
              </div>
            </div>
            <Badge
              className={`shrink-0 ${blockerStatusColors[blocker.status] || "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground"}`}
            >
              {t(`status.${STATUS_I18N[blocker.status] || blocker.status}`)}
            </Badge>
          </div>
        ))}
      </div>
    </div>
  );
}
