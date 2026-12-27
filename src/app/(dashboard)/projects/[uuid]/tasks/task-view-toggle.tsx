"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { LayoutGrid, GitBranch, Plus, List, Lightbulb, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePanelUrl } from "@/hooks/use-panel-url";
import { ProposalFilter } from "@/components/proposal-filter";
import type { TaskBlock } from "@/lib/task-block";
import { visibleUnresolvedLinks } from "@/lib/task-links";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import type { BoardTasks, TaskLink, TaskResponse } from "@/services/task.service";
import { clientLogger } from "@/lib/logger-client";
import { fetchTasksAction } from "./actions";
import { KanbanBoard } from "./kanban-board";
import { DagView } from "./dag-view";
import { TaskDetailPanel } from "./task-detail-panel";
import { TaskBlockerLines } from "./task-blocker-lines";
import { useCanEditProject } from "@/contexts/project-access-context";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { isAgentAssignee } from "@/lib/assignee-identity";
import { priorityColors } from "@/lib/priority-colors";
import { motion } from "framer-motion";
import { buildTaskScopeQuery, parseTaskScopeFilter, taskMatchesScope, toBoardScope, IDEA_UUID_PARAM, PROPOSAL_UUIDS_PARAM } from "./task-scope-filter";
import { getTaskIdeaSourceAction } from "./[taskUuid]/source-actions";
import { readProjectTask } from "./read-project-task";
import { QuestionsPendingBadge } from "@/components/questions-pending-badge";
import { useOpenQuestionTargets } from "@/hooks/use-open-question-targets";

interface Task {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  isDeploy?: boolean;
  proposalUuid: string | null;
  ideaUuid?: string | null;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
  } | null;
  dependsOn?: TaskLink[];
  block?: TaskBlock | null;
  acceptanceStatus?: string;
  acceptanceSummary?: { total: number; required: number; passed: number; failed: number; pending: number; requiredPassed: number; requiredFailed: number; requiredPending: number };
}

interface TaskViewToggleProps {
  projectUuid: string;
  initialTasks: Task[];
  initialBoard: BoardTasks;
  initialScopeKey?: string;
  currentUserUuid: string;
}

// Status color configuration (same as kanban-board)
const statusColors: Record<string, string> = {
  open: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]",
  in_progress: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]",
  to_verify: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]",
  done: "bg-[#E0F2F1] dark:bg-[#12292a] text-[#00796B] dark:text-[#4FD1C0]",
  closed: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
};

// Status to i18n key mapping
const statusI18nKeys: Record<string, string> = {
  open: "open",
  assigned: "assigned",
  in_progress: "inProgress",
  to_verify: "toVerify",
  done: "done",
  closed: "closed",
};

// Status filter tabs for list view
const statusFilters = [
  { id: "all", labelKey: "allStatuses", statuses: [] as string[] },
  { id: "todo", labelKey: "todo", statuses: ["open", "assigned"] },
  { id: "in_progress", labelKey: "inProgress", statuses: ["in_progress"] },
  { id: "to_verify", labelKey: "toVerify", statuses: ["to_verify"] },
  { id: "done", labelKey: "done", statuses: ["done", "closed"] },
];

/**
 * The list holds at most 1,000 tasks. Reads a selected task it does not hold,
 * and again after each server render, as listed tasks are refreshed.
 * `listedTasks` must be the server's own array: a new one means a new render.
 */
function useUnlistedTask(
  projectUuid: string, taskUuid: string | null, listedTasks: Task[], onTaskUnavailable: (taskUuid: string) => void,
) {
  const [found, setFound] = useState<TaskResponse | null>(null);
  useEffect(() => {
    if (!taskUuid) {
      // A later selection of the same task must not start from this copy.
      setFound(null);
      return;
    }
    const controller = new AbortController();
    readProjectTask(taskUuid, projectUuid, controller.signal).then((task) => {
      // A read that failed for another reason keeps the task already shown.
      if (controller.signal.aborted || task === "unknown") return;
      if (task === "refused") {
        setFound(null);
        onTaskUnavailable(taskUuid);
      } else {
        setFound(task);
      }
    }).catch((error) => {
      if (!controller.signal.aborted) clientLogger.error("Failed to load selected task:", error);
    });
    return () => { controller.abort(); };
  }, [projectUuid, taskUuid, listedTasks, onTaskUnavailable]);
  return found?.uuid === taskUuid && found.project?.uuid === projectUuid ? found : null;
}

export function TaskViewToggle({ projectUuid, initialTasks, initialBoard, initialScopeKey, currentUserUuid }: TaskViewToggleProps) {
  const t = useTranslations();
  const canEdit = useCanEditProject();
  const isMobile = useIsMobile();
  const searchParams = useSearchParams();
  const [view, setView] = useState<"kanban" | "dag" | "list">("kanban");
  const [refreshBoardOnMount, setRefreshBoardOnMount] = useState(false);
  const [lastBoard, setLastBoard] = useState<{ projectUuid: string; scopeKey: string; data: BoardTasks }>();
  const rememberBoard = useCallback((data: BoardTasks, scopeKey: string) => {
    setLastBoard({ projectUuid, scopeKey, data });
  }, [projectUuid]);
  const openQuestionTasks = useOpenQuestionTargets(projectUuid, "task");

  const basePath = `/projects/${projectUuid}/tasks`;
  const { selectedId: linkedTaskUuid, selectedTab, openPanel, closePanel, switchTab } = usePanelUrl(basePath);
  const router = useRouter();
  const pathname = usePathname();

  // Parse the task scope (proposalUuids and/or the idea's linked Quick Tasks)
  // from the URL for filtering
  const proposalParam = searchParams.get(PROPOSAL_UUIDS_PARAM);
  const ideaParam = searchParams.get(IDEA_UUID_PARAM);
  const scopeFilter = useMemo(() => parseTaskScopeFilter({
    get: (name) => name === PROPOSAL_UUIDS_PARAM ? proposalParam : ideaParam,
  }), [proposalParam, ideaParam]);
  const boardScope = useMemo(() => toBoardScope(scopeFilter), [scopeFilter]);
  const scopeKey = buildTaskScopeQuery(boardScope?.proposalUuids ?? [], boardScope?.ideaUuid);

  const [unavailableTask, setUnavailableTask] = useState<{ projectUuid: string; taskUuid: string; scopeKey?: string } | null>(null);
  const linkIsDismissed = unavailableTask?.projectUuid === projectUuid
    && unavailableTask.taskUuid === linkedTaskUuid
    && (unavailableTask.scopeKey === undefined || unavailableTask.scopeKey === scopeKey);
  if (unavailableTask && !linkIsDismissed) setUnavailableTask(null);
  const selectedTaskUuid = linkIsDismissed ? null : linkedTaskUuid;

  // Share the dismissal across views. Writing history here could cancel a pending navigation.
  const dismissUnavailableTask = useCallback((taskUuid: string, scopeKey?: string) => {
    setUnavailableTask({ projectUuid, taskUuid, scopeKey });
  }, [projectUuid]);

  const openTaskPanel = useCallback((taskUuid: string) => {
    setUnavailableTask(null);
    openPanel(taskUuid);
  }, [openPanel]);

  const currentBoard = lastBoard?.projectUuid === projectUuid && lastBoard.scopeKey === scopeKey
    ? lastBoard : null;
  const scopeIdeaUuid = scopeFilter?.ideaUuid ?? null;

  // Title of the idea the scope is limited to, for the removable filter chip.
  const [scopeIdeaTitle, setScopeIdeaTitle] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setScopeIdeaTitle(null);
    if (!scopeIdeaUuid) return;
    getTaskIdeaSourceAction(scopeIdeaUuid).then((idea) => {
      if (!cancelled) setScopeIdeaTitle(idea?.title ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [scopeIdeaUuid]);

  const clearIdeaScope = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(IDEA_UUID_PARAM);
    const query = params.toString();
    const href = `${pathname}${query ? `?${query}` : ""}`;
    if (view === "kanban") {
      window.history.replaceState(null, "", href);
    } else {
      router.replace(href, { scroll: false });
    }
  }, [router, pathname, searchParams, view]);

  // Board filters skip the server render behind the other views. Next drops a pending
  // refresh on history.replaceState, so ask again on URL changes until tasks arrive.
  const lastScopeKey = useRef(scopeKey);
  const boardFiltered = useRef(false);
  const staleTasks = useRef<Task[] | null>(null);
  useEffect(() => {
    if (view === "kanban") {
      if (lastScopeKey.current !== scopeKey) boardFiltered.current = true;
    } else {
      if (boardFiltered.current) {
        boardFiltered.current = false;
        staleTasks.current = initialTasks;
      }
      if (staleTasks.current === initialTasks) router.refresh();
    }
    lastScopeKey.current = scopeKey;
  }, [view, scopeKey, initialTasks, pathname, searchParams, router]);

  // Switch to list view on mobile after hydration
  useEffect(() => {
    if (isMobile && view === "kanban") {
      setView("list");
    }
  }, [isMobile]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showCreatePanel, setShowCreatePanel] = useState(false);
  const [dagRefreshKey, setDagRefreshKey] = useState(0);
  const [activeFilter, setActiveFilter] = useState("all");

  const [listRevision, setListRevision] = useState(0);
  const readListRevision = useRef(0);
  const [liveList, setLiveList] = useState<{ projectUuid: string; source: Task[]; tasks: Task[] }>();
  useRealtimeEntityTypeEvent("task", () => setListRevision((revision) => revision + 1));

  // Read the list independently of route refreshes, which a panel URL change
  // can discard. Only the latest read can replace the displayed tasks.
  useEffect(() => {
    if (view !== "list" || listRevision === readListRevision.current) return;
    let superseded = false;
    fetchTasksAction(projectUuid).then((result) => {
      if (superseded || !result.success) return;
      readListRevision.current = listRevision;
      setLiveList({ projectUuid, source: initialTasks, tasks: result.data });
    }).catch((error) => {
      if (!superseded) clientLogger.error("Failed to refresh task list:", error);
    });
    return () => { superseded = true; };
  }, [view, projectUuid, initialTasks, listRevision]);

  const listedTasks = view === "list" && liveList?.projectUuid === projectUuid && liveList.source === initialTasks
    ? liveList.tasks : initialTasks;

  const listedTask = useMemo(
    () => (selectedTaskUuid ? listedTasks.find(t => t.uuid === selectedTaskUuid) ?? null : null),
    [selectedTaskUuid, listedTasks]
  );
  // The board reads a selected task it does not hold itself, so only the other views read here.
  const unlistedTask = useUnlistedTask(projectUuid, listedTask || view === "kanban" ? null : selectedTaskUuid, listedTasks, dismissUnavailableTask);
  const selectedTask: Task | null = listedTask ?? unlistedTask;

  const handleDependencyChange = useCallback(() => {
    setDagRefreshKey(prev => prev + 1);
  }, []);

  // Apply both proposal filter and status filter
  const proposalFilteredTasks = useMemo(() => {
    if (!scopeFilter) return listedTasks;
    return listedTasks.filter(task => taskMatchesScope(task, scopeFilter));
  }, [listedTasks, scopeFilter]);

  const filteredTasks = useMemo(() => {
    const filter = statusFilters.find(f => f.id === activeFilter);
    if (!filter || filter.statuses.length === 0) return proposalFilteredTasks;
    return proposalFilteredTasks.filter(task => filter.statuses.includes(task.status));
  }, [proposalFilteredTasks, activeFilter]);

  return (
    <>
      {/* Proposal Filter */}
      <div className="mb-4 flex flex-wrap items-center gap-2 overflow-x-auto">
        <ProposalFilter projectUuid={projectUuid} clientSide={view === "kanban"} />
        {scopeIdeaUuid && (
          <Badge
            variant="secondary"
            className="h-7 gap-1.5 border-border bg-secondary pl-2.5 pr-1 text-xs font-normal text-foreground"
          >
            <Lightbulb className="h-3 w-3 shrink-0 text-primary" />
            <span className="max-w-[200px] truncate">
              {t("tasks.ideaFilter.label", { title: scopeIdeaTitle ?? t("tasks.ideaFilter.fallbackTitle") })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-5 w-5 rounded-full text-muted-foreground hover:text-foreground"
              aria-label={t("tasks.ideaFilter.clear")}
              onClick={clearIdeaScope}
            >
              <X className="h-3 w-3" />
            </Button>
          </Badge>
        )}
      </div>

      {/* Toolbar: View Toggle + New Task */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-1 rounded-lg bg-secondary p-1 w-fit">
          {/* List view button - shown on mobile */}
          {isMobile && (
            <Button
              variant="ghost"
              size="sm"
              className={`h-8 gap-1.5 rounded-md px-3 text-xs ${
                view === "list"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => setView("list")}
            >
              <List className="h-3.5 w-3.5" />
              {t("tasks.listView")}
            </Button>
          )}
          {/* Kanban button - hidden on mobile */}
          {!isMobile && (
            <Button
              variant="ghost"
              size="sm"
              className={`h-8 gap-1.5 rounded-md px-3 text-xs ${
                view === "kanban"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => {
                if (view !== "kanban") setRefreshBoardOnMount(true);
                setView("kanban");
              }}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              {t("tasks.kanbanView")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className={`h-8 gap-1.5 rounded-md px-3 text-xs ${
              view === "dag"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => setView("dag")}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {t("tasks.dagView")}
          </Button>
        </div>
        {canEdit && (
          <Button
            className="bg-primary hover:bg-[#B56A42] text-white"
            onClick={() => {
              if (selectedTaskUuid) closePanel();
              setShowCreatePanel(true);
            }}
          >
            <Plus className="mr-2 h-4 w-4" />
            {t("tasks.newTask")}
          </Button>
        )}
      </div>

      {/* View Content */}
      {view === "list" ? (
        <>
          {/* Status filter tabs */}
          <div className="mb-4 flex gap-1 overflow-x-auto border-b border-border pb-2">
            {statusFilters.map((filter) => {
              const count = filter.statuses.length === 0
                ? proposalFilteredTasks.length
                : proposalFilteredTasks.filter(task => filter.statuses.includes(task.status)).length;
              return (
                <Button
                  key={filter.id}
                  variant="ghost"
                  size="sm"
                  className={`h-8 shrink-0 rounded-md px-3 text-xs ${
                    activeFilter === filter.id
                      ? "bg-secondary text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => setActiveFilter(filter.id)}
                >
                  {filter.id === "all" ? t(`tasks.${filter.labelKey}`) : t(`status.${filter.labelKey}`)}
                  <span className="ml-1.5 rounded-full bg-card px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {count}
                  </span>
                </Button>
              );
            })}
          </div>

          {/* Task list */}
          <div className="flex-1 space-y-2 overflow-y-auto">
            {filteredTasks.length === 0 ? (
              <motion.div
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.2, ease: [0, 0, 0.2, 1] }}
                className="flex h-24 items-center justify-center rounded-lg border-2 border-dashed border-border text-sm text-muted-foreground"
              >
                {t("tasks.noTasks")}
              </motion.div>
            ) : (
              filteredTasks.map((task) => (
                <Card
                  key={task.uuid}
                  className="cursor-pointer border-border bg-card p-4 transition-all hover:border-primary hover:shadow-sm"
                  onClick={() => openTaskPanel(task.uuid)}
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <h4 className="font-medium text-foreground truncate">{task.title}</h4>
                        {task.description && (
                          <p className="mt-1 line-clamp-1 text-sm text-muted-foreground">
                            {task.description}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {openQuestionTasks.has(task.uuid) && <QuestionsPendingBadge />}
                        {task.storyPoints != null && task.storyPoints > 0 && (
                          <span className="rounded bg-[#FFF3E0] dark:bg-[#3a2a12] px-2 py-0.5 text-xs font-medium text-[#E65100] dark:text-[#F0A050]">
                            {task.storyPoints}h
                          </span>
                        )}
                        <Badge className={priorityColors[task.priority] || ""}>
                          {t(`priority.${task.priority}`)}
                        </Badge>
                        <Badge className={statusColors[task.status] || ""}>
                          {t(`status.${statusI18nKeys[task.status] || task.status}`)}
                        </Badge>
                      </div>
                    </div>
                    <TaskBlockerLines
                      block={task.block}
                      unfinished={visibleUnresolvedLinks(task.dependsOn ?? [])}
                      variant="list"
                    />
                  </div>
                  {task.assignee && (
                    <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                      {isAgentAssignee(task.assignee) && (
                        <AgentAvatar
                          name={task.assignee.name}
                          size={16}
                          className="shrink-0 rounded-full"
                        />
                      )}
                      <span className="truncate">{task.assignee.name}</span>
                    </div>
                  )}
                </Card>
              ))
            )}
          </div>

          {/* Detail panel for list view */}
          {selectedTask && (
            <TaskDetailPanel
              task={selectedTask}
              projectUuid={projectUuid}
              currentUserUuid={currentUserUuid}
              onClose={closePanel}
              onDependencyChange={handleDependencyChange}
              urlTab={selectedTab}
              onTabChange={switchTab}
            />
          )}
        </>
      ) : view === "kanban" ? (
        <KanbanBoard
          projectUuid={projectUuid}
          initialBoard={currentBoard?.data ?? initialBoard}
          initialScopeKey={currentBoard?.scopeKey ?? initialScopeKey}
          onBoardLoaded={rememberBoard}
          refreshOnMount={refreshBoardOnMount}
          selectedListTask={selectedTask && taskMatchesScope(selectedTask, scopeFilter) ? selectedTask : null}
          currentUserUuid={currentUserUuid}
          selectedTaskUuid={selectedTaskUuid}
          openQuestionTasks={openQuestionTasks}
          onTaskSelect={openTaskPanel}
          onPanelClose={closePanel}
          onTaskUnavailable={dismissUnavailableTask}
          selectedTab={selectedTab}
          onTabChange={switchTab}
          scope={boardScope}
        />
      ) : (
        <div className="flex flex-1 flex-col">
          <DagView
            projectUuid={projectUuid}
            onTaskSelect={openTaskPanel}
            refreshKey={dagRefreshKey}
          />
          {selectedTask && (
            <TaskDetailPanel
              task={selectedTask}
              projectUuid={projectUuid}
              currentUserUuid={currentUserUuid}
              onClose={closePanel}
              onDependencyChange={handleDependencyChange}
              urlTab={selectedTab}
              onTabChange={switchTab}
            />
          )}
        </div>
      )}

      {/* Create Task Panel */}
      {showCreatePanel && !selectedTaskUuid && (
        <TaskDetailPanel
          task={null}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          onClose={() => setShowCreatePanel(false)}
          onCreated={() => setShowCreatePanel(false)}
        />
      )}
    </>
  );
}
