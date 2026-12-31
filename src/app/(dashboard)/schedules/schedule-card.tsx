"use client";

import { useId, type MouseEvent, type ReactNode, type Ref } from "react";
import { Ellipsis, Eye, History, Pause, Play, Zap } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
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
 * The per-schedule actions the dashboard owns. Every layout calls these,
 * so permissions, pending state and dialog focus restore live in one place.
 */
export interface ScheduleRowActions {
  /** Registers the button that gets focus back after a dialog: the menu trigger, or without a menu the one that opens History. */
  returnFocusRef: Ref<HTMLButtonElement>;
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

/** Stands in place of the Create button for someone who may not change any schedule. */
export function ViewOnlyBadge() {
  const t = useTranslations("schedules");
  return <Badge variant="outline"><Eye aria-hidden="true" /> {t("viewOnly")}</Badge>;
}

/**
 * The ellipsis menu for one schedule. The table and stacked list put every action in it; the card shows Run now
 * and Pause/Resume as buttons, so its menu holds only History, Edit and Delete. Only for schedules the viewer may change.
 */
export function ScheduleActionsMenu({
  schedule, actions, pending, includeRunActions,
}: {
  schedule: ScheduleDto;
  actions: ScheduleRowActions;
  pending: boolean;
  includeRunActions: boolean;
}) {
  const t = useTranslations("schedules");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={actions.returnFocusRef} variant="ghost" size="icon" aria-label={t("rowActions", { name: schedule.name })} disabled={pending}>
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={actions.openHistory}>{t("history.title")}</DropdownMenuItem>
        {includeRunActions && <>
          <DropdownMenuItem onSelect={actions.run}>{t("runNow")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={actions.togglePaused}>
            {schedule.enabled ? t("pause") : t("resume")}
          </DropdownMenuItem>
        </>}
        <DropdownMenuItem onSelect={actions.edit}>{t("edit")}</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={actions.remove}>{t("delete")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The schedule name as a wrapping link that opens History; the table and the stacked list share it. */
export function ScheduleNameButton({ name, onClick, ref }: {
  name: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={ref}
      variant="link"
      className="h-auto shrink justify-start p-0 text-left font-medium whitespace-normal wrap-anywhere"
      onClick={onClick}
    >
      {name}
    </Button>
  );
}

/** One labelled value, for use inside a `<dl>`. `inline` puts the label beside the value. */
export function ScheduleField({ label, inline = false, className, children }: {
  label: string;
  inline?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", inline ? "flex flex-wrap items-baseline gap-x-1.5" : "space-y-1", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** Phone list item for one schedule: every field and action of the table row, stacked. */
export function ScheduleStackedItem({
  schedule, projectName, assigneeName, canEdit, pending, actions, onNameClick,
}: {
  schedule: ScheduleDto;
  projectName: string | undefined;
  assigneeName: string | undefined;
  canEdit: boolean;
  pending: boolean;
  actions: ScheduleRowActions;
  onNameClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useTranslations("schedules");
  return (
    <li className="space-y-3 p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1.5">
          <ScheduleNameButton name={schedule.name} onClick={onNameClick} ref={canEdit ? undefined : actions.returnFocusRef} />
          <div className="flex flex-wrap gap-1">
            <ScheduleStatusBadge enabled={schedule.enabled} />
            {schedule.isDeploy && <DeploymentBadge compact />}
          </div>
        </div>
        {canEdit && <div className="-mt-2 -mr-2 shrink-0">
          <ScheduleActionsMenu schedule={schedule} actions={actions} pending={pending} includeRunActions />
        </div>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <ScheduleField label={t("columns.cron")} className="col-span-2">
          <CronSummary cron={schedule.cron} timezone={schedule.timezone} />
        </ScheduleField>
        <ScheduleField label={t("columns.nextRun")}><ScheduleNextRun schedule={schedule} /></ScheduleField>
        <ScheduleField label={t("columns.lastRun")}><ScheduleLastRun schedule={schedule} /></ScheduleField>
        <ScheduleField label={t("columns.project")}>{projectName ?? t("unavailable")}</ScheduleField>
        <ScheduleField label={t("columns.assignee")}>{assigneeName ?? t("unavailable")}</ScheduleField>
      </dl>
    </li>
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
          <ScheduleField label={t("columns.project")}>{projectName ?? t("unavailable")}</ScheduleField>
          <ScheduleField label={t("columns.assignee")}>{assigneeName ?? t("unavailable")}</ScheduleField>
          <ScheduleField label={t("columns.cron")} className="col-span-2">
            <CronSummary cron={schedule.cron} timezone={schedule.timezone} />
          </ScheduleField>
          <ScheduleField label={t("columns.nextRun")}><ScheduleNextRun schedule={schedule} /></ScheduleField>
          <ScheduleField label={t("columns.lastRun")}><ScheduleLastRun schedule={schedule} /></ScheduleField>
        </dl>
      </CardContent>
      <CardFooter className="gap-2 border-t px-4 [.border-t]:pt-4">
        {canEdit ? <>
          <Button variant="outline" size="sm" aria-describedby={titleId} disabled={pending} onClick={actions.run}>
            <Zap aria-hidden="true" /> {t("runNow")}
          </Button>
          <Button variant="outline" size="sm" aria-describedby={titleId} disabled={pending} onClick={actions.togglePaused}>
            {schedule.enabled
              ? <><Pause aria-hidden="true" /> {t("pause")}</>
              : <><Play aria-hidden="true" /> {t("resume")}</>}
          </Button>
          <div className="ml-auto">
            <ScheduleActionsMenu schedule={schedule} actions={actions} pending={pending} includeRunActions={false} />
          </div>
        </> : (
          <Button ref={actions.returnFocusRef} variant="outline" size="sm" aria-describedby={titleId} onClick={actions.openHistory}>
            <History aria-hidden="true" /> {t("history.title")}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
