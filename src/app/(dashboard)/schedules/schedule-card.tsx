"use client";

import { useId, type Ref } from "react";
import { Ellipsis, Pause, Play, Zap } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { DeploymentBadge } from "@/components/deployment-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CronSummary, formatScheduleDate, ScheduleOutcomeBadge, ScheduleTaskLink } from "./schedule-display";
import type { ScheduleDto } from "./schedule-types";

/**
 * The per-schedule actions the dashboard owns. The table row and the card both call these,
 * so permissions, pending state and dialog focus restore live in one place.
 */
export interface ScheduleRowActions {
  /** Registers the menu trigger as the focus-restore target for dialogs opened from the menu. */
  menuTriggerRef: Ref<HTMLButtonElement>;
  openHistory: () => void;
  run: () => void;
  togglePaused: () => void;
  edit: () => void;
  remove: () => void;
}

/** Last run outcome with the task link when the run produced or reused a task. */
export function ScheduleLastRun({ schedule }: { schedule: ScheduleDto }) {
  const t = useTranslations("schedules");
  const lastRunHasTask = schedule.lastRunOutcome === "created" || schedule.lastRunOutcome === "skipped";
  return (
    <>
      {schedule.lastRunOutcome ? <ScheduleOutcomeBadge outcome={schedule.lastRunOutcome} /> : t("noValue")}
      {lastRunHasTask && schedule.lastTaskUuid && (
        <div className="mt-1 text-xs">
          <ScheduleTaskLink uuid={schedule.lastTaskUuid} projectUuid={schedule.lastTaskProjectUuid ?? schedule.projectUuid} />
        </div>
      )}
    </>
  );
}

export function ScheduleNextRun({ schedule }: { schedule: ScheduleDto }) {
  const t = useTranslations("schedules");
  const locale = useLocale();
  return schedule.nextRunAt
    ? <time dateTime={schedule.nextRunAt}>{formatScheduleDate(schedule.nextRunAt, locale, schedule.timezone)}</time>
    : <>{t("noValue")}</>;
}

export function ScheduleStatusBadge({ enabled }: { enabled: boolean }) {
  const t = useTranslations("schedules");
  return <Badge variant={enabled ? "secondary" : "outline"}>{enabled ? t("enabled") : t("paused")}</Badge>;
}

/**
 * The ellipsis menu for one schedule. The table puts every action in it; the card shows Run now
 * and Pause/Resume as buttons, so its menu holds only History, Edit and Delete.
 */
export function ScheduleActionsMenu({
  schedule, actions, canEdit, pending, includeRunActions,
}: {
  schedule: ScheduleDto;
  actions: ScheduleRowActions;
  canEdit: boolean;
  pending: boolean;
  includeRunActions: boolean;
}) {
  const t = useTranslations("schedules");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={actions.menuTriggerRef} variant="ghost" size="icon" aria-label={t("rowActions", { name: schedule.name })} disabled={pending}>
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={actions.openHistory}>{t("history.title")}</DropdownMenuItem>
        {includeRunActions && <>
          <DropdownMenuItem disabled={!canEdit} onSelect={actions.run}>{t("runNow")}</DropdownMenuItem>
          <DropdownMenuItem disabled={!canEdit} onSelect={actions.togglePaused}>
            {schedule.enabled ? t("pause") : t("resume")}
          </DropdownMenuItem>
        </>}
        <DropdownMenuItem disabled={!canEdit} onSelect={actions.edit}>{t("edit")}</DropdownMenuItem>
        <DropdownMenuItem disabled={!canEdit} variant="destructive" onSelect={actions.remove}>{t("delete")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Grid-view card for one schedule: every field of the table row, plus its actions. */
export function ScheduleCard({
  schedule, projectName, assigneeName, canEdit, pending, actions,
}: {
  schedule: ScheduleDto;
  projectName: string | undefined;
  assigneeName: string | undefined;
  canEdit: boolean;
  /** True while any schedule action is in flight; the table disables its actions the same way. */
  pending: boolean;
  actions: ScheduleRowActions;
}) {
  const t = useTranslations("schedules");
  const titleId = useId();
  const field = "min-w-0 space-y-1";
  const label = "text-xs text-muted-foreground";

  return (
    <Card role="group" aria-labelledby={titleId} className="h-full gap-4 py-4" data-testid="schedule-card">
      <CardHeader className="px-4">
        <div className="flex items-start justify-between gap-2">
          <CardTitle id={titleId} className="min-w-0 break-words">{schedule.name}</CardTitle>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {schedule.isDeploy && <DeploymentBadge compact />}
            <ScheduleStatusBadge enabled={schedule.enabled} />
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex-1 px-4 text-sm">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
          <div className={field}>
            <dt className={label}>{t("columns.project")}</dt>
            <dd className="break-words">{projectName ?? t("unavailable")}</dd>
          </div>
          <div className={field}>
            <dt className={label}>{t("columns.assignee")}</dt>
            <dd className="break-words">{assigneeName ?? t("unavailable")}</dd>
          </div>
          <div className={`${field} col-span-2`}>
            <dt className={label}>{t("columns.cron")}</dt>
            <dd className="break-words"><CronSummary cron={schedule.cron} timezone={schedule.timezone} /></dd>
          </div>
          <div className={field}>
            <dt className={label}>{t("columns.nextRun")}</dt>
            <dd><ScheduleNextRun schedule={schedule} /></dd>
          </div>
          <div className={field}>
            <dt className={label}>{t("columns.lastRun")}</dt>
            <dd><ScheduleLastRun schedule={schedule} /></dd>
          </div>
        </dl>
      </CardContent>
      <CardFooter className="gap-2 border-t px-4 [.border-t]:pt-4">
        <Button variant="outline" size="sm" aria-describedby={titleId} disabled={!canEdit || pending} onClick={actions.run}>
          <Zap aria-hidden="true" /> {t("runNow")}
        </Button>
        <Button variant="outline" size="sm" aria-describedby={titleId} disabled={!canEdit || pending} onClick={actions.togglePaused}>
          {schedule.enabled
            ? <><Pause aria-hidden="true" /> {t("pause")}</>
            : <><Play aria-hidden="true" /> {t("resume")}</>}
        </Button>
        <div className="ml-auto">
          <ScheduleActionsMenu schedule={schedule} actions={actions} canEdit={canEdit} pending={pending} includeRunActions={false} />
        </div>
      </CardFooter>
    </Card>
  );
}
