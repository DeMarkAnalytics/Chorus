"use client";

import { useRef, useState } from "react";
import { CalendarClock, Ellipsis, Plus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import cronstrue from "cronstrue";
import "cronstrue/locales/ja";
import "cronstrue/locales/ko";
import "cronstrue/locales/zh_CN";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { ScheduleEditor } from "./schedule-editor";
import { ScheduleHistory } from "./schedule-history";
import { formatScheduleDate, ScheduleOutcomeBadge, ScheduleTaskLink } from "./schedule-display";
import type { CreateScheduleInput, ScheduleTemplate, UpdateScheduleInput } from "@/services/schedule.service";
import type { ScheduleDto, ScheduleRunDto } from "./schedule-types";
import { scheduleRequest, ScheduleRequestError, useSchedules } from "./use-schedules";

type Action = "run" | "pause" | "resume" | "delete";
const ALL_PROJECTS = "all";
function templateValues(template: ScheduleTemplate) {
  return {
    title: template.title,
    description: template.description || null,
    priority: template.priority ?? "medium",
    storyPoints: template.storyPoints ?? null,
    acceptanceCriteriaItems: template.acceptanceCriteriaItems.map(({ description, required }) => ({
      description,
      required: required ?? true,
    })),
  };
}

const CRON_LOCALES: Record<string, string> = { zh: "zh_CN", ja: "ja", ko: "ko" };

function CronSummary({ cron, timezone }: Pick<ScheduleDto, "cron" | "timezone">) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  let summary = t("customSchedule");
  const [, , dayOfMonth, , dayOfWeek] = cron.trim().split(/\s+/);
  const andDays = dayOfWeek?.startsWith("+");
  // Croner ORs the day selectors by default. The formatter can describe those
  // expressions as AND, and can normalize selectors such as */1 differently.
  // Standalone last/nearest/nth selectors agree across parsers. Combinations
  // such as 5-6L and MON-FRI#2 must keep their raw expressions.
  const ambiguousMonthDay = /[LW]/i.test(dayOfMonth) && !/^(?:LW?|[0-9]{1,2}W)$/i.test(dayOfMonth);
  const ambiguousWeekDay = /[L#]/i.test(dayOfWeek) &&
    !/^\+?(?:0*[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT)(?:L|#[1-5])$/i.test(dayOfWeek);
  const unambiguousDays = andDays || [dayOfMonth, dayOfWeek].some((field) => field === "*" || field === "?");
  if (unambiguousDays && !ambiguousMonthDay && !ambiguousWeekDay) {
    try {
      summary = cronstrue.toString(cron.replace(/\+/g, ""), {
        locale: CRON_LOCALES[locale] ?? "en",
        logicalAndDayFields: andDays,
      });
    } catch {
      // The raw cron expression remains visible when the formatter cannot parse it.
    }
  }

  return (
    <>
      <div className="font-medium">{summary}</div>
      <div className="text-xs text-muted-foreground">
        <code>{cron}</code> · {timezone}
      </div>
    </>
  );
}

export function SchedulesDashboard({
  canViewSchedules, checkingAccess, refreshSession,
}: {
  canViewSchedules: boolean;
  checkingAccess: boolean;
  refreshSession?: () => Promise<boolean>;
}) {
  const t = useTranslations("schedules");
  const locale = useLocale();
  const rowActions = useRef(new Map<string, HTMLButtonElement>());
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [projectFilter, setProjectFilter] = useState(ALL_PROJECTS);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<{ schedule: ScheduleDto | null } | null>(null);
  const [history, setHistory] = useState<ScheduleDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleDto | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { schedules, options } = useSchedules(
    canViewSchedules, projectFilter === ALL_PROJECTS ? null : projectFilter, revision, refreshSession,
  );
  const projects = options.data?.projects ?? [];
  const assignees = options.data?.assignees ?? [];
  const reload = () => setRevision((previous) => previous + 1);

  function restoreDialogFocus(event: Event) {
    event.preventDefault();
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target?.isConnected && !target.matches(":disabled")) target.focus();
    else filterTrigger.current?.focus();
  }

  async function save(input: CreateScheduleInput) {
    if (editor?.schedule) {
      const original = editor.schedule;
      const changes: UpdateScheduleInput = {};
      for (const field of ["name", "cron", "timezone", "assigneeUuid", "enabled"] as const) {
        if (input[field] !== original[field]) Object.assign(changes, { [field]: input[field] });
      }
      if (JSON.stringify(templateValues(input.template)) !== JSON.stringify(templateValues(original.template))) {
        changes.template = input.template;
      }
      if (!Object.keys(changes).length) return;
      await scheduleRequest(`/${editor.schedule.uuid}`, { method: "PATCH", body: JSON.stringify(changes) });
    } else {
      await scheduleRequest("", { method: "POST", body: JSON.stringify(input) });
    }
    reload();
  }

  async function act(schedule: ScheduleDto, action: Action) {
    setPending(schedule.uuid);
    setActionError(null);
    setDeleteError(null);
    setNotice(null);
    try {
      if (action === "delete") {
        await scheduleRequest(`/${schedule.uuid}`, { method: "DELETE" });
        returnFocus.current = filterTrigger.current;
        setDeleteTarget(null);
        if (history?.uuid === schedule.uuid) setHistory(null);
      } else {
        const run = await scheduleRequest<ScheduleRunDto | ScheduleDto>(
          `/${schedule.uuid}/${action}`, { method: "POST" },
        );
        if ("outcome" in run) {
          setNotice(t("runResult", { outcome: t(`outcomes.${run.outcome}`) }));
        }
      }
      reload();
    } catch (error) {
      const message = error instanceof ScheduleRequestError && error.status === 409
        ? t("concurrentAction") : t("actionError");
      if (action === "delete") setDeleteError(message);
      else setActionError(message);
    } finally {
      setPending(null);
    }
  }

  if (checkingAccess) return <p role="status" className="p-4 text-muted-foreground md:p-6">{t("loading")}</p>;
  if (!canViewSchedules || schedules.status === "forbidden" || options.status === "forbidden") {
    return <p role="status" className="p-4 text-muted-foreground md:p-6">{t("forbidden")}</p>;
  }

  return (
    <section className="min-w-0 space-y-5 p-4 md:p-6" aria-labelledby="schedules-heading">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="schedules-heading" className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <CalendarClock aria-hidden="true" className="size-6" /> {t("title")}
        </h1>
        <Button disabled={!projects.some((project) => project.canEdit)} onClick={(event) => {
          returnFocus.current = event.currentTarget;
          setEditor({ schedule: null });
        }}>
          <Plus aria-hidden="true" /> {t("create")}
        </Button>
      </header>
      <div className="flex items-center gap-3">
        <Select value={projectFilter} onValueChange={setProjectFilter}>
          <SelectTrigger ref={filterTrigger} aria-label={t("filterProject")} className="min-w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROJECTS}>{t("allProjects")}</SelectItem>
            {projects.map((project) => <SelectItem key={project.uuid} value={project.uuid}>{project.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
      {schedules.status === "error" || options.status === "error" ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
          {t("loadError")} <Button onClick={reload} variant="outline" size="sm">{t("retry")}</Button>
        </div>
      ) : schedules.status === "loading" || options.status === "loading" ? (
        <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : (
        <div className="rounded-lg border bg-card">
          <Table aria-labelledby="schedules-heading">
            <TableHeader>
              <TableRow>
                {(["name", "project", "cron", "assignee", "status", "nextRun", "lastRun"] as const).map((column) => (
                  <TableHead key={column} scope="col">{t(`columns.${column}`)}</TableHead>
                ))}
                <TableHead scope="col"><span className="sr-only">{t("actions")}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedules.data?.length === 0 && <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{t("empty")}</TableCell>
              </TableRow>}
              {schedules.data?.map((schedule) => {
                const project = projects.find((item) => item.uuid === schedule.projectUuid);
                const assignee = assignees.find((item) => item.uuid === schedule.assigneeUuid);
                const lastRunHasTask = schedule.lastRunOutcome === "created" || schedule.lastRunOutcome === "skipped";
                const rememberRowActions = () => { returnFocus.current = rowActions.current.get(schedule.uuid) ?? null; };
                return (
                  <TableRow key={schedule.uuid}>
                    <TableCell>
                      <Button variant="link" className="h-auto p-0 font-medium" onClick={(event) => {
                        returnFocus.current = event.currentTarget;
                        setHistory(schedule);
                      }}>
                        {schedule.name}
                      </Button>
                    </TableCell>
                    <TableCell>{project?.name ?? t("unavailable")}</TableCell>
                    <TableCell><CronSummary cron={schedule.cron} timezone={schedule.timezone} /></TableCell>
                    <TableCell>{assignee?.name ?? t("unavailable")}</TableCell>
                    <TableCell><Badge variant={schedule.enabled ? "secondary" : "outline"}>
                      {schedule.enabled ? t("enabled") : t("paused")}
                    </Badge></TableCell>
                    <TableCell>{schedule.nextRunAt
                      ? <time dateTime={schedule.nextRunAt}>{formatScheduleDate(schedule.nextRunAt, locale, schedule.timezone)}</time>
                      : t("noValue")}</TableCell>
                    <TableCell>
                      {schedule.lastRunOutcome ? <ScheduleOutcomeBadge outcome={schedule.lastRunOutcome} /> : t("noValue")}
                      {lastRunHasTask && schedule.lastTaskUuid && (
                        <div className="mt-1 text-xs">
                          <ScheduleTaskLink uuid={schedule.lastTaskUuid} projectUuid={schedule.lastTaskProjectUuid ?? schedule.projectUuid} />
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button ref={(button) => {
                            if (button) rowActions.current.set(schedule.uuid, button);
                            else rowActions.current.delete(schedule.uuid);
                          }} variant="ghost" size="icon" aria-label={t("rowActions", { name: schedule.name })} disabled={pending !== null}>
                            <Ellipsis aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => {
                            rememberRowActions();
                            setHistory(schedule);
                          }}>{t("history.title")}</DropdownMenuItem>
                          <DropdownMenuItem disabled={!project?.canEdit} onSelect={() => void act(schedule, "run")}>{t("runNow")}</DropdownMenuItem>
                          <DropdownMenuItem disabled={!project?.canEdit} onSelect={() => void act(schedule, schedule.enabled ? "pause" : "resume")}>
                            {schedule.enabled ? t("pause") : t("resume")}
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={!project?.canEdit} onSelect={() => {
                            rememberRowActions();
                            setEditor({ schedule });
                          }}>{t("edit")}</DropdownMenuItem>
                          <DropdownMenuItem disabled={!project?.canEdit} variant="destructive" onSelect={() => {
                            rememberRowActions();
                            setDeleteError(null);
                            setDeleteTarget(schedule);
                          }}>{t("delete")}</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {editor && <ScheduleEditor
        key={editor.schedule?.uuid ?? "new"} open onOpenChange={(open) => { if (!open) setEditor(null); }}
        schedule={editor.schedule} projects={projects} onSave={save} onCloseAutoFocus={restoreDialogFocus}
      />}
      <ScheduleHistory schedule={history} onClose={() => setHistory(null)} revision={revision} refreshSession={refreshSession} onCloseAutoFocus={restoreDialogFocus} />
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !pending) setDeleteTarget(null); }}>
        <AlertDialogContent onCloseAutoFocus={restoreDialogFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteDescription", { name: deleteTarget?.name ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(pending)}>{t("cancel")}</AlertDialogCancel>
            <Button variant="destructive" disabled={Boolean(pending)} onClick={() => { if (deleteTarget) void act(deleteTarget, "delete"); }}>
              {t("delete")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
