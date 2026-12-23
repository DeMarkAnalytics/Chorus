"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { CalendarClock, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { DeploymentBadge } from "@/components/deployment-badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { templateValues } from "./template-values";
import { AtJobs, useAtJobActions } from "./at-jobs";
import { ScheduleEditor } from "./schedule-editor";
import { ScheduleHistory } from "./schedule-history";
import { CronSummary } from "./schedule-display";
import {
  ScheduleActionsMenu, ScheduleCard, ScheduleField, ScheduleLastRun, ScheduleNameButton, ScheduleNextRun,
  ScheduleStackedItem, ScheduleStatusBadge, type ScheduleRowActions,
} from "./schedule-card";
import { VIEW_MODES, ViewModeToggle, type ViewMode } from "@/components/view-mode-toggle";
import { useFitsWidth } from "@/hooks/use-fits-width";
import { useIsMobile } from "@/hooks/use-mobile";
import { useStoredChoice } from "@/hooks/use-stored-choice";
import { cn } from "@/lib/utils";
import type { CreateScheduleInput, UpdateScheduleInput } from "@/services/schedule.service";
import type { ScheduleDto, ScheduleRunDto } from "./schedule-types";
import { scheduleRequest, ScheduleRequestError, useSchedules } from "./use-schedules";

type Action = "run" | "pause" | "resume" | "delete";
const ALL_PROJECTS = "all";
export const SCHEDULES_VIEW_MODE_KEY = "chorus_schedules_view_mode";
/** List width in px from which all eight columns stay readable; narrower lists fold three of them. */
const ALL_COLUMNS_MIN_WIDTH = 880;
const ALL_COLUMNS = {
  name: "w-[18%]", project: "w-[13%]", cron: "w-[20%]", assignee: "w-[12%]", status: "", nextRun: "w-[13%]", lastRun: "",
} as const;
const WRAP = "whitespace-normal wrap-anywhere";
const FOLDED_COLUMNS = { name: "w-[28%]", cron: "w-[28%]", status: "", nextRun: "w-[24%]" } as const;

export function SchedulesDashboard({
  canViewSchedules, checkingAccess, refreshSession, activeTab, onTabChange,
}: {
  canViewSchedules: boolean;
  checkingAccess: boolean;
  activeTab?: "at-jobs" | "recurring";
  onTabChange?: (value: string) => void;
  refreshSession?: () => Promise<boolean>;
}) {
  const t = useTranslations("schedules");
  const atJobActions = useAtJobActions();
  const rowActions = useRef(new Map<string, HTMLButtonElement>());
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  // A card's Run now / Pause button is disabled while its action is pending, which drops focus;
  // it is refocused once the action settles.
  const actionFocus = useRef<HTMLElement | null>(null);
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
  const [viewMode, setViewMode] = useStoredChoice<ViewMode>(SCHEDULES_VIEW_MODE_KEY, VIEW_MODES, "list");
  const isMobile = useIsMobile();
  // Exactly one view is mounted, so the per-schedule focus-restore refs and aria-labels are never
  // duplicated. Below md the stacked list always shows, whatever the stored choice.
  const showGrid = viewMode === "grid" && !isMobile;
  const [tableRef, showAllColumns] = useFitsWidth<HTMLDivElement>(ALL_COLUMNS_MIN_WIDTH);
  const columns = Object.entries(showAllColumns ? ALL_COLUMNS : FOLDED_COLUMNS) as [keyof typeof ALL_COLUMNS, string][];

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
      if (input.isDeploy !== undefined && input.isDeploy !== (original.isDeploy ?? false)) {
        changes.isDeploy = input.isDeploy;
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

  useEffect(() => {
    const target = actionFocus.current;
    if (pending !== null || !target) return;
    actionFocus.current = null;
    if (target.isConnected && !target.matches(":disabled")) target.focus();
  }, [pending]);

  async function act(schedule: ScheduleDto, action: Action) {
    if (action !== "delete" && document.activeElement instanceof HTMLButtonElement) {
      actionFocus.current = document.activeElement;
    }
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

  /** One set of handlers per schedule, shared by the table row and the card. */
  function actionsFor(schedule: ScheduleDto): ScheduleRowActions {
    const rememberRowActions = () => { returnFocus.current = rowActions.current.get(schedule.uuid) ?? null; };
    return {
      menuTriggerRef: (button) => {
        if (button) rowActions.current.set(schedule.uuid, button);
        else rowActions.current.delete(schedule.uuid);
      },
      openHistory: () => {
        rememberRowActions();
        setHistory(schedule);
      },
      run: () => void act(schedule, "run"),
      togglePaused: () => void act(schedule, schedule.enabled ? "pause" : "resume"),
      edit: () => {
        rememberRowActions();
        setEditor({ schedule });
      },
      remove: () => {
        rememberRowActions();
        setDeleteError(null);
        setDeleteTarget(schedule);
      },
    };
  }

  function openHistoryFromName(event: MouseEvent<HTMLButtonElement>, schedule: ScheduleDto) {
    returnFocus.current = event.currentTarget;
    setHistory(schedule);
  }

  if (checkingAccess) return <p role="status" className="p-4 text-muted-foreground md:p-6">{t("loading")}</p>;
  if (!canViewSchedules || schedules.status === "forbidden" || options.status === "forbidden") {
    return <p role="status" className="p-4 text-muted-foreground md:p-6">{t("forbidden")}</p>;
  }

  return (
    <section className="min-w-0 space-y-5 p-4 md:p-6" aria-labelledby="schedules-heading">
      <Tabs value={activeTab} defaultValue="recurring" onValueChange={onTabChange}>
        <TabsList aria-label={t("title")}>
          <TabsTrigger value="recurring">{t("at.recurring")}</TabsTrigger>
          <TabsTrigger value="at-jobs">{t("at.tab")}</TabsTrigger>
        </TabsList>
        <TabsContent value="at-jobs">
          <AtJobs actions={atJobActions} projects={projects} refreshSession={refreshSession} />
        </TabsContent>
        <TabsContent value="recurring" className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="schedules-heading" className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <CalendarClock aria-hidden="true" className="size-6" /> {t("title")}
        </h1>
        <div className="flex items-center gap-3">
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <Button disabled={!projects.some((project) => project.canEdit)} onClick={(event) => {
            returnFocus.current = event.currentTarget;
            setEditor({ schedule: null });
          }}>
            <Plus aria-hidden="true" /> {t("create")}
          </Button>
        </div>
      </header>
      <div className="flex items-center gap-3">
        <Select value={projectFilter} onValueChange={setProjectFilter}>
          <SelectTrigger ref={filterTrigger} aria-label={t("filterProject")} className="max-w-full min-w-48">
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
      ) : showGrid ? (
        schedules.data?.length === 0 ? (
          <p className="rounded-lg border bg-card py-8 text-center text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul aria-labelledby="schedules-heading" className="grid grid-cols-2 gap-4 lg:grid-cols-3">
            {schedules.data?.map((schedule) => {
              const project = projects.find((item) => item.uuid === schedule.projectUuid);
              const assignee = assignees.find((item) => item.uuid === schedule.assigneeUuid);
              return (
                <li key={schedule.uuid} className="min-w-0">
                  <ScheduleCard
                    schedule={schedule}
                    projectName={project?.name}
                    assigneeName={assignee?.name}
                    canEdit={Boolean(project?.canEdit)}
                    pending={pending !== null}
                    actions={actionsFor(schedule)}
                  />
                </li>
              );
            })}
          </ul>
        )
      ) : isMobile ? (
        schedules.data?.length === 0 ? (
          <p className="rounded-lg border bg-card py-8 text-center text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul aria-labelledby="schedules-heading" className="divide-y rounded-lg border bg-card">
            {schedules.data?.map((schedule) => {
              const project = projects.find((item) => item.uuid === schedule.projectUuid);
              const assignee = assignees.find((item) => item.uuid === schedule.assigneeUuid);
              return (
                <ScheduleStackedItem
                  key={schedule.uuid}
                  schedule={schedule}
                  projectName={project?.name}
                  assigneeName={assignee?.name}
                  canEdit={Boolean(project?.canEdit)}
                  pending={pending !== null}
                  actions={actionsFor(schedule)}
                  onNameClick={(event) => openHistoryFromName(event, schedule)}
                />
              );
            })}
          </ul>
        )
      ) : (
        <div ref={tableRef} className="rounded-lg border bg-card">
          <Table aria-labelledby="schedules-heading">
            <TableHeader>
              <TableRow>
                {columns.map(([column, width]) => (
                  <TableHead key={column} scope="col" className={cn("whitespace-normal", width)}>{t(`columns.${column}`)}</TableHead>
                ))}
                <TableHead scope="col"><span className="sr-only">{t("actions")}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedules.data?.length === 0 && <TableRow>
                <TableCell colSpan={columns.length + 1} className="py-8 text-center text-muted-foreground">{t("empty")}</TableCell>
              </TableRow>}
              {schedules.data?.map((schedule) => {
                const project = projects.find((item) => item.uuid === schedule.projectUuid);
                const assignee = assignees.find((item) => item.uuid === schedule.assigneeUuid);
                return (
                  <TableRow key={schedule.uuid}>
                    <TableCell className={WRAP}>
                      <ScheduleNameButton name={schedule.name} onClick={(event) => openHistoryFromName(event, schedule)} />
                      {!showAllColumns && (
                        <dl className="mt-1 space-y-0.5 text-xs">
                          <ScheduleField inline label={t("columns.project")}>{project?.name ?? t("unavailable")}</ScheduleField>
                          <ScheduleField inline label={t("columns.assignee")}>{assignee?.name ?? t("unavailable")}</ScheduleField>
                        </dl>
                      )}
                    </TableCell>
                    {showAllColumns && <TableCell className={WRAP}>{project?.name ?? t("unavailable")}</TableCell>}
                    <TableCell className={WRAP}><CronSummary cron={schedule.cron} timezone={schedule.timezone} /></TableCell>
                    {showAllColumns && <TableCell className={WRAP}>{assignee?.name ?? t("unavailable")}</TableCell>}
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <ScheduleStatusBadge enabled={schedule.enabled} />
                        {schedule.isDeploy && <DeploymentBadge compact />}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <ScheduleNextRun schedule={schedule} />
                      {!showAllColumns && (
                        <dl className="mt-1 text-xs">
                          <ScheduleField inline label={t("columns.lastRun")}><ScheduleLastRun schedule={schedule} /></ScheduleField>
                        </dl>
                      )}
                    </TableCell>
                    {showAllColumns && <TableCell className="whitespace-normal"><ScheduleLastRun schedule={schedule} /></TableCell>}
                    <TableCell className="text-right">
                      <ScheduleActionsMenu
                        schedule={schedule} actions={actionsFor(schedule)} canEdit={Boolean(project?.canEdit)}
                        pending={pending !== null} includeRunActions
                      />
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
        </TabsContent>
      </Tabs>
    </section>
  );
}
