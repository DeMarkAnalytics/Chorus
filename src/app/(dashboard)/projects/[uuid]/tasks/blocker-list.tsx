"use client";

import { useTranslations } from "next-intl";
import { Monitor } from "lucide-react";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { Badge } from "@/components/ui/badge";
import { isAgentAssignee } from "@/lib/assignee-identity";
import { isHiddenTaskLink } from "@/lib/task-links";
import { BLOCKER_STATUS_COLORS, BLOCKER_STATUS_FALLBACK } from "@/lib/task-status-style";
import type { TaskBlocker } from "@/services/task.service";
import { STATUS_I18N } from "../graph/node-status";
import { HiddenTaskLine } from "./hidden-task-line";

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
              className={`shrink-0 ${BLOCKER_STATUS_COLORS[blocker.status] || BLOCKER_STATUS_FALLBACK}`}
            >
              {t(`status.${STATUS_I18N[blocker.status] || blocker.status}`)}
            </Badge>
          </div>
        ))}
      </div>
    </div>
  );
}
