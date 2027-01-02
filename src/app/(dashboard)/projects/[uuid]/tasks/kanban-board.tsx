"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import { CriterionEvidence } from "@/components/criterion-evidence";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  DragDropContext,
  Droppable,
  Draggable,
  BeforeCapture,
  DragUpdate,
  DropResult,
} from "@hello-pangea/dnd";
import { PresenceIndicator } from "@/components/ui/presence-indicator";
import { TriangleAlert } from "lucide-react";
import { AssigneeInstanceLine } from "@/components/agent-presence";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { isAgentAssignee } from "@/lib/assignee-identity";
import { motion, LayoutGroup } from "framer-motion";
import { ANIM } from "@/lib/animation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VerifyTaskDialog } from "@/components/verify-task-dialog";
import { toAcceptanceScope } from "@/lib/approval-scope";
import { loadReviewNotice, type ReviewNoticeKind } from "@/app/(dashboard)/projects/review-notice";
import { moveTaskToColumnAction, fetchBoardTasksAction } from "./actions";
import { verifyTaskAction } from "./[taskUuid]/actions";
import { clientLogger } from "@/lib/logger-client";
import { TaskDetailPanel } from "./task-detail-panel";
import { TaskBlockerLines } from "./task-blocker-lines";
import { getBoardWorkerCountsAction } from "./session-actions";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { useCanEditProject } from "@/contexts/project-access-context";
import { usePendingCount } from "@/contexts/pending-count-context";
import type { BoardScope, BoardTasks, TaskLink, TaskResponse } from "@/services/task.service";
import type { TaskBlock } from "@/lib/task-block";
import { visibleUnresolvedLinks } from "@/lib/task-links";
import { totalTaskStoryPoints } from "@/lib/task-story-points";
import { DependencyBlockedDialog, type BlockedStart } from "./dependency-blocked-dialog";
import type { TaskSetOfTask } from "@/services/task-set-view.service";
import { STATUS_I18N } from "../graph/node-status";
import { buildTaskScopeQuery, taskMatchesScope } from "./task-scope-filter";
import { readProjectTask } from "./read-project-task";
import { QuestionsPendingBadge } from "@/components/questions-pending-badge";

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
    avatarSeed?: string | null;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
    // Present only when type === "agent_instance": the pinned (host, cwd) place.
    instance?: { agentUuid: string; host: string; cwd: string | null };
  } | null;
  dependsOn?: TaskLink[];
  block?: TaskBlock | null;
  acceptanceCriteriaItems?: TaskResponse["acceptanceCriteriaItems"];
  acceptanceStatus?: string;
  acceptanceSummary?: { total: number; required: number; passed: number; failed: number; pending: number; requiredPassed: number; requiredFailed: number; requiredPending: number };
}

interface KanbanBoardProps {
  projectUuid: string;
  initialBoard: Omit<BoardTasks, "tasks"> & { tasks: Task[] };
  initialScopeKey?: string;
  refreshOnMount?: boolean;
  onBoardLoaded?: (data: BoardTasks, scopeKey: string) => void;
  selectedListTask?: Task | null;
  currentUserUuid: string;
  selectedTaskUuid?: string | null;
  onTaskSelect: (taskUuid: string) => void;
  onPanelClose: () => void;
  onTaskUnavailable: (taskUuid: string, scopeKey?: string) => void;
  selectedTab?: string | null;
  onTabChange?: (tab: string) => void;
  scope?: BoardScope;
  openQuestionTasks: Set<string>;
}

// Status color configuration
const statusColors: Record<string, string> = {
  open: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]",
  in_progress: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]",
  to_verify: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]",
  done: "bg-[#E0F2F1] dark:bg-[#12292a] text-[#00796B] dark:text-[#4FD1C0]",
  closed: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
};

// Kanban column configuration
const columnConfigs = [
  { id: "todo", labelKey: "todo", statuses: ["open", "assigned"] },
  { id: "in_progress", labelKey: "inProgress", statuses: ["in_progress"] },
  { id: "to_verify", labelKey: "toVerify", statuses: ["to_verify"] },
  { id: "done", labelKey: "done", statuses: ["done", "closed"] },
];

export function KanbanBoard({ projectUuid, initialBoard, initialScopeKey = "", refreshOnMount = false, onBoardLoaded, selectedListTask, currentUserUuid, selectedTaskUuid, onTaskSelect, onPanelClose, onTaskUnavailable, selectedTab, onTabChange, scope = null, openQuestionTasks }: KanbanBoardProps) {
  const t = useTranslations();
  // Viewers can browse the board but not drag tasks between columns.
  const canEdit = useCanEditProject();
  // A move into or out of "to verify" adds a row to the Pending list or takes one out.
  const { refreshAll: refreshPending } = usePendingCount();
  const scopeKey = buildTaskScopeQuery(scope?.proposalUuids ?? [], scope?.ideaUuid);
  const initialScopeMatches = initialScopeKey === scopeKey;
  const [{ tasks, hiddenDoneCount, loadedScopeKey }, setBoard] = useState({
    ...initialBoard,
    loadedScopeKey: initialScopeKey,
  });
  const [failedScopeKey, setFailedScopeKey] = useState<string | null>(null);
  const [initialBadgeTasks] = useState(() => initialScopeMatches ? initialBoard.tasks : []);
  const [workerSnapshot, setWorkerSnapshot] = useState<{
    projectUuid: string;
    counts: Record<string, number>;
  }>();
  const workerCounts = workerSnapshot?.projectUuid === projectUuid
    ? workerSnapshot.counts : {};
  const [blockedMove, setBlockedMove] = useState<BlockedStart | null>(null);
  const [gateDialogOpen, setGateDialogOpen] = useState(false);
  const gateDialogContent = useRef<HTMLDivElement>(null);
  const gateDialogDismiss = useRef<HTMLButtonElement>(null);
  const [gateDialogCriteria, setGateDialogCriteria] = useState<Array<{ uuid: string; description: string; required: boolean; status: string; evidence: string | null }>>([]);
  const [isDragging, setIsDragging] = useState(false);
  // Drops that need a confirmation, asked one after another.
  const [verifyDrops, setVerifyDrops] = useState<{ task: Task; reviewNotice: ReviewNoticeKind }[]>([]);
  const verifyDrop = verifyDrops[0];
  // Cards dropped on Done whose review status is still loading. They can't be dragged meanwhile.
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const visibleTasks = useRef(tasks);
  useLayoutEffect(() => { visibleTasks.current = tasks; }, [tasks]);
  const draggedStatus = useRef<string | undefined>(undefined);
  // Loaded once a card is over Done, so that the drop rarely has to wait for it.
  const dragReview = useRef<{ taskUuid: string; notice: Promise<ReviewNoticeKind | null> } | null>(null);

  // Discard superseded responses when a task event or scope change starts a newer read.
  const boardRequest = useRef(0);
  const workerRequest = useRef(0);
  const currentWorkerScope = useRef(scopeKey);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const refreshWorkerCounts = useCallback(async (boardTasks: Task[]) => {
    const badgeRequest = ++workerRequest.current;
    const result = await getBoardWorkerCountsAction(projectUuid, boardTasks.map((task) => task.uuid)).catch((error) => {
      clientLogger.error("Failed to refresh board worker counts:", error);
      return null;
    });
    if (mounted.current && badgeRequest === workerRequest.current && result?.success && result.data) {
      setWorkerSnapshot({ projectUuid, counts: result.data });
    }
  }, [projectUuid]);

  const refetchTasks = useCallback(async () => {
    const request = ++boardRequest.current;
    setFailedScopeKey(null);
    const result = await fetchBoardTasksAction(projectUuid, scope).catch((error) => {
      clientLogger.error("Failed to refresh board tasks:", error);
      return null;
    });
    if (!mounted.current || request !== boardRequest.current) return;
    if (!result?.success) {
      setFailedScopeKey(scopeKey);
      return;
    }
    setBoard({ ...result.data, loadedScopeKey: scopeKey });
    onBoardLoaded?.(result.data, scopeKey);
    await refreshWorkerCounts(result.data.tasks);
  }, [projectUuid, scope, scopeKey, onBoardLoaded, refreshWorkerCounts]);

  useRealtimeEntityTypeEvent("task", refetchTasks);

  // Next queues client Server Actions. Read badges for cards already on the
  // screen before queuing the mount refresh, so a slow board read cannot hold them up.
  const initialBadgeRequest = useRef<typeof refreshWorkerCounts>(null);
  useEffect(() => {
    if (initialBadgeTasks.length && initialBadgeRequest.current !== refreshWorkerCounts) {
      initialBadgeRequest.current = refreshWorkerCounts;
      refreshWorkerCounts(initialBadgeTasks);
    }
  }, [initialBadgeTasks, refreshWorkerCounts]);

  // Returning from another view needs a fresh board, since both the scope
  // and the tasks may have changed since the initial server snapshot.
  const currentRefetch = useRef(!refreshOnMount && initialScopeMatches ? refetchTasks : null);
  useEffect(() => {
    if (currentWorkerScope.current !== scopeKey) {
      currentWorkerScope.current = scopeKey;
      workerRequest.current++;
    }
    if (currentRefetch.current !== refetchTasks) {
      currentRefetch.current = refetchTasks;
      setBlockedMove(null);
      setGateDialogOpen(false);
      setVerifyDrops([]);
      refetchTasks();
    }
  }, [refetchTasks, scopeKey]);

  const taskScope = useMemo(
    () => scope && { proposalUuids: new Set(scope.proposalUuids), ideaUuid: scope.ideaUuid },
    [scope],
  );
  const boardSelectedTask = useMemo(
    () => loadedScopeKey === scopeKey
      ? tasks.find((task) => task.uuid === selectedTaskUuid && taskMatchesScope(task, taskScope))
      : undefined,
    [loadedScopeKey, scopeKey, selectedTaskUuid, tasks, taskScope],
  );
  const [taskDetail, setTaskDetail] = useState<{ projectUuid: string; task: Task } | null>(null);
  const lastKnownTask = taskDetail?.projectUuid === projectUuid && taskDetail.task.uuid === selectedTaskUuid
    ? taskDetail.task : selectedListTask;
  const selectedTask = boardSelectedTask
    ?? (lastKnownTask && taskMatchesScope(lastKnownTask, taskScope) ? lastKnownTask : null);

  // A selected task absent from the board may have aged out, moved, or been deleted.
  // Validate it directly before relying on its cached details. With more than 1,000
  // tasks the list may not hold it either, so this read is then the only copy.
  useEffect(() => {
    if (boardSelectedTask) {
      setTaskDetail({ projectUuid, task: boardSelectedTask });
      return;
    }
    if (!selectedTaskUuid) return;
    const controller = new AbortController();

    async function validateSelection(taskUuid: string) {
      const data = await readProjectTask(taskUuid, projectUuid, controller.signal);
      if (controller.signal.aborted || data === "unknown") return;
      if (data === "refused" || !taskMatchesScope(data, taskScope)) {
        setTaskDetail(null);
        // A readable task may be available under a different filter.
        onTaskUnavailable(taskUuid, data === "refused" ? undefined : scopeKey);
      } else {
        // Revalidating an identical set of criteria should not reset edits.
        setTaskDetail((previous) => {
          const oldTask = previous?.task.uuid === data.uuid ? previous.task : selectedListTask;
          const acceptanceCriteriaItems = oldTask
            && JSON.stringify(oldTask.acceptanceCriteriaItems) === JSON.stringify(data.acceptanceCriteriaItems)
            ? oldTask.acceptanceCriteriaItems : data.acceptanceCriteriaItems;
          return { projectUuid, task: { ...data, acceptanceCriteriaItems } };
        });
      }
    }

    validateSelection(selectedTaskUuid).catch((error) => {
      if (!controller.signal.aborted) clientLogger.error("Failed to validate selected task:", error);
    });
    return () => { controller.abort(); };
  }, [boardSelectedTask, selectedTaskUuid, selectedListTask, tasks, projectUuid, scopeKey, taskScope, onTaskUnavailable]);

  const getTasksForColumn = (statuses: string[]) => {
    return tasks.filter((task) => statuses.includes(task.status));
  };


  const handleBeforeCapture = ({ draggableId }: BeforeCapture) => {
    draggedStatus.current = tasks.find((task) => task.uuid === draggableId)?.status;
    dragReview.current = null;
  };

  const reviewOfDragged = (taskUuid: string) => {
    if (dragReview.current?.taskUuid !== taskUuid) {
      dragReview.current = { taskUuid, notice: loadReviewNotice("task", taskUuid) };
    }
    return dragReview.current.notice;
  };

  const handleDragUpdate = ({ draggableId, source, destination }: DragUpdate) => {
    if (source.droppableId === "to_verify" && destination?.droppableId === "done") void reviewOfDragged(draggableId);
  };

  const handleDragEnd = async (result: DropResult) => {
    setIsDragging(false);
    const { destination, source, draggableId } = result;
    const expectedStatus = draggedStatus.current;
    draggedStatus.current = undefined;

    // Dropped outside a column
    if (!destination) return;

    // Dropped in the same place
    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    const taskUuid = draggableId;
    const newColumnId = destination.droppableId;
    if (newColumnId === "todo" && source.droppableId === "todo") return;

    // Find the task
    const task = tasks.find((t) => t.uuid === taskUuid);
    if (expectedStatus !== undefined && task?.status !== expectedStatus) {
      toast.error(t("tasks.statusChanged"));
      currentRefetch.current?.();
      return;
    }
    if (!task) return;
    // Below, any task that is not in To Verify is submitted. A finished one must stay finished.
    if (newColumnId === "done" && (task.status === "done" || task.status === "closed")) return;

    // Determine the new status based on destination column
    let newStatus: string;
    if (newColumnId === "todo") {
      newStatus = task.assignee ? "assigned" : "open";
    } else if (newColumnId === "in_progress") {
      newStatus = "in_progress";
    } else if (newColumnId === "to_verify") {
      newStatus = "to_verify";
    } else if (newColumnId === "done") {
      // If coming from to_verify, set to done, otherwise set to to_verify
      newStatus = task.status === "to_verify" ? "done" : "to_verify";
    } else {
      return;
    }

    if (newStatus === "done") {
      setChecking((previous) => new Set(previous).add(taskUuid));
      const reviewNotice = await reviewOfDragged(taskUuid);
      setChecking((previous) => new Set([...previous].filter((uuid) => uuid !== taskUuid)));
      const activeBoard = mounted.current && currentRefetch.current === refetchTasks;
      if (activeBoard && visibleTasks.current.find((row) => row.uuid === taskUuid)?.status !== task.status) {
        toast.error(t("tasks.statusChanged"));
        currentRefetch.current?.();
        return;
      }
      if (reviewNotice) {
        if (activeBoard) setVerifyDrops((previous) => [...previous, { task, reviewNotice }]);
        return;
      }
    }

    // Optimistically update the UI
    const optimisticTask = { ...task, status: newStatus };
    setBoard((previous) => ({
      ...previous,
      tasks: previous.tasks.map((row) => row === task ? optimisticTask : row),
    }));

    const result2 = await moveTaskToColumnAction(taskUuid, newColumnId, projectUuid, task.status);

    if (!result2.success) {
      // Only revert the optimistic row if a board refetch hasn't replaced it.
      setBoard((previous) => ({
        ...previous,
        tasks: previous.tasks.map((row) => row === optimisticTask ? task : row),
      }));

      // Only an active board in the original scope can present a move dialog.
      const canShowMoveDialog = mounted.current && currentRefetch.current === refetchTasks;

      // A manual block or unfinished dependencies refuse a start.
      if ("blocked" in result2 && result2.blocked && "blockers" in result2) {
        if (!canShowMoveDialog) return;
        setBlockedMove({
          taskUuid, expectedStatus: task.status, title: task.title, blockers: result2.blockers ?? [], block: result2.block,
          set: "setWaiting" in result2 ? result2.setWaiting as TaskSetOfTask | undefined : undefined,
        });
        return;
      }

      // Show gate blocked dialog with criteria details
      if ("gateBlocked" in result2 && result2.gateBlocked) {
        if (!canShowMoveDialog) return;
        const criteria = "unresolvedCriteria" in result2 && Array.isArray(result2.unresolvedCriteria) ? result2.unresolvedCriteria : [];
        setGateDialogCriteria(criteria as Array<{ uuid: string; description: string; required: boolean; status: string; evidence: string | null }>);
        setGateDialogOpen(true);
      } else if ("reason" in result2 && result2.reason === "statusChanged") {
        toast.error(t("tasks.statusChanged"));
        currentRefetch.current?.();
      } else if (result2.error) {
        toast.error("openRoundNumber" in result2 && result2.openRoundNumber != null ? t("questions.submitBlocked", { number: result2.openRoundNumber }) : result2.error);
        if ("refreshBoard" in result2 && result2.refreshBoard) currentRefetch.current?.();
      }
    } else {
      refreshPending();
      if ("needsAssignee" in result2 && result2.needsAssignee) {
        setBoard((previous) => ({
          ...previous,
          tasks: previous.tasks.map((row) => row === optimisticTask ? { ...row, status: "open", assignee: null } : row),
        }));
        if (mounted.current && currentRefetch.current === refetchTasks) toast.info(t("openItemsPreserved" in result2 && result2.openItemsPreserved ? "tasks.needsAssigneeWithOpenItems" : "tasks.needsAssignee"));
      }
      // Refetch tasks to get the latest data (local update, no full-page refresh)
      currentRefetch.current?.();
    }
  };

  const scopeLoadFailed = failedScopeKey === scopeKey;
  return (
    <>
    {loadedScopeKey !== scopeKey ? (
      <p role={scopeLoadFailed ? "alert" : "status"} className="p-4 text-sm text-muted-foreground">
        {t(scopeLoadFailed ? "common.genericError" : "tasks.loadingTasks")}
      </p>
    ) : (
    <DragDropContext
      onBeforeCapture={handleBeforeCapture}
      onDragStart={() => setIsDragging(true)}
      onDragUpdate={handleDragUpdate}
      onDragEnd={handleDragEnd}
    >
      <LayoutGroup>
      <div className="flex flex-1 gap-4 overflow-x-auto pb-4">
        {columnConfigs.map((column) => {
          const columnTasks = getTasksForColumn(column.statuses);
          const columnHours = totalTaskStoryPoints(columnTasks);
          return (
            <div
              key={column.id}
              className="flex w-[300px] flex-shrink-0 flex-col rounded-xl bg-secondary p-4"
            >
              {/* Column Header */}
              <div className="mb-4 flex items-center justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-medium text-foreground">{t(`status.${column.labelKey}`)}</h3>
                  <span className="rounded-full bg-card px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    {columnTasks.length}
                  </span>
                  {column.id === "done" && hiddenDoneCount > 0 && (
                    <span className="text-xs text-muted-foreground">
                      {t("tasks.doneHidden", { count: hiddenDoneCount })}
                    </span>
                  )}
                </div>
                {columnHours > 0 && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-3 w-3"
                    >
                      <circle cx="12" cy="12" r="10" />
                      <polyline points="12 6 12 12 16 14" />
                    </svg>
                    {columnHours}h
                  </span>
                )}
              </div>

              {/* Droppable Area */}
              <Droppable droppableId={column.id}>
                {(provided, snapshot) => (
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className={`flex-1 space-y-3 overflow-y-auto min-h-[100px] rounded-lg pt-3 pr-3 transition-colors ${
                      snapshot.isDraggingOver ? "bg-border" : ""
                    }`}
                  >
                    {columnTasks.length === 0 && !snapshot.isDraggingOver ? (
                      <div
                        className="flex h-24 items-center justify-center rounded-lg border-2 border-dashed border-border text-sm text-muted-foreground"
                      >
                        {t("tasks.noTasks")}
                      </div>
                    ) : (
                      columnTasks.map((task, index) => {
                        const unfinished = visibleUnresolvedLinks(task.dependsOn ?? []);
                        const blocked = unfinished.length > 0 || !!task.block;

                        return (
                        <Draggable
                          key={task.uuid}
                          draggableId={task.uuid}
                          index={index}
                          isDragDisabled={!canEdit || checking.has(task.uuid)}
                        >
                          {(provided, snapshot) => (
                            <div
                              ref={provided.innerRef}
                              {...provided.draggableProps}
                              {...provided.dragHandleProps}
                              onClick={() => {
                                if (!snapshot.isDragging) {
                                  onTaskSelect(task.uuid);
                                }
                              }}
                              style={provided.draggableProps.style}
                            >
                              <motion.div
                                className="relative"
                                layoutId={isDragging ? undefined : `task-card-${task.uuid}`}
                                transition={ANIM.spring}
                              >
                                {workerCounts[task.uuid] > 0 && (
                                  <div className="absolute -top-3 -right-3 z-10 flex h-11 w-11 items-center justify-center rounded-full border-2 border-green-400 bg-card shadow-sm">
                                    <img src="/typing-animation.gif" alt="" className="h-8 w-8" />
                                  </div>
                                )}
                              <PresenceIndicator entityType="task" entityUuid={task.uuid}>
                              <Card
                                aria-busy={checking.has(task.uuid) || undefined}
                                className={`cursor-pointer p-4 transition-all aria-busy:animate-pulse ${
                                  blocked
                                    ? "border-dashed border-[#D1D1D1] dark:border-[#3a3a40] bg-card/60"
                                    : "border-border bg-card hover:border-primary"
                                } hover:shadow-sm ${
                                  snapshot.isDragging
                                    ? "shadow-lg rotate-2"
                                    : ""
                                }`}
                              >
                                <div className="mb-2 flex items-start justify-between">
                                  <Badge
                                    className={
                                      statusColors[task.status] || ""
                                    }
                                  >
                                    {t(`status.${STATUS_I18N[task.status] || task.status}`)}
                                  </Badge>
                                  <div className="flex items-center gap-1.5">
                                    {task.storyPoints != null && task.storyPoints > 0 && (
                                    <span className="flex items-center gap-1 rounded bg-[#FFF3E0] dark:bg-[#3a2a12] px-2 py-0.5 text-xs font-medium text-[#E65100] dark:text-[#F0A050]">
                                      <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        className="h-3 w-3"
                                      >
                                        <circle cx="12" cy="12" r="10" />
                                        <polyline points="12 6 12 12 16 14" />
                                      </svg>
                                      {task.storyPoints}h
                                    </span>
                                    )}
                                  </div>
                                </div>
                                <h4 className="mb-1 font-medium text-foreground">
                                  {task.title}
                                </h4>
                                {task.description && (
                                  <p className="mb-2 line-clamp-2 text-sm text-muted-foreground">
                                    {task.description}
                                  </p>
                                )}

                                <TaskBlockerLines block={task.block} unfinished={unfinished} variant="board" />

                                <div className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
                                  {task.assignee ? (
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                      <span className="flex items-center gap-1">
                                        {isAgentAssignee(task.assignee) ? (
                                          <AgentAvatar
                                            name={task.assignee.name}
                                            size={16}
                                            className="shrink-0 rounded-full"
                                          />
                                        ) : (
                                          <UserAvatar userUuid={task.assignee.uuid} name={task.assignee.name} avatarSeed={task.assignee.avatarSeed} size={16} decorative />
                                        )}
                                        <span className="truncate">{task.assignee.name}</span>
                                      </span>
                                      {/* Pinned (host, cwd) place for an agent_instance assignee. */}
                                      {task.assignee.type === "agent_instance" && task.assignee.instance && (
                                        <AssigneeInstanceLine
                                          cwd={task.assignee.instance.cwd}
                                          host={task.assignee.instance.host}
                                          showHost={false}
                                          className="pl-4"
                                        />
                                      )}
                                    </span>
                                  ) : task.status === "open" && canEdit ? (
                                    <span className="text-[#9F4E2C] dark:text-[#E2A27D]">
                                      {t("common.assign")}
                                    </span>
                                  ) : (
                                    <span>{t("common.unassigned")}</span>
                                  )}
                                  <span className="flex items-center gap-1">
                                    {openQuestionTasks.has(task.uuid) && <QuestionsPendingBadge className="h-4" />}
                                    {workerCounts[task.uuid] > 0 && (
                                      <Badge variant="outline" className="h-4 gap-1 border-green-300 dark:border-[#2a4a34] px-1.5 text-[10px] text-green-700 dark:text-[#6FD19A]">
                                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-green-500" />
                                        {t("sessions.workerCount", { count: workerCounts[task.uuid] })}
                                      </Badge>
                                    )}
                                    {task.acceptanceSummary && task.acceptanceSummary.total > 0 && (() => {
                                      const s = task.acceptanceSummary;
                                      const isVerifyCol = task.status === "to_verify";
                                      const allPassed = s.requiredPassed === s.required && s.required > 0;
                                      const hasFailed = s.requiredFailed > 0;
                                      let badgeClass = "bg-secondary text-muted-foreground";
                                      if (isVerifyCol) {
                                        badgeClass = allPassed
                                          ? "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]"
                                          : hasFailed
                                            ? "bg-red-50 text-[#C4574C] dark:bg-[#331619] dark:text-[#F0897E]"
                                            : "bg-amber-50 text-[#D97706] dark:bg-[#332a12] dark:text-[#E0B44E]";
                                      }
                                      return (
                                        <Badge className={`h-4 gap-1 border-0 px-1.5 text-[9px] ${badgeClass}`}>
                                          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-2.5 w-2.5"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>
                                          {s.passed}/{s.total}
                                        </Badge>
                                      );
                                    })()}
                                  </span>
                                </div>
                              </Card>
                              </PresenceIndicator>
                              </motion.div>
                            </div>
                          )}
                        </Draggable>
                      );
                      })
                    )}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </div>
          );
        })}
      </div>
      </LayoutGroup>
    </DragDropContext>
    )}

    {/* Task Detail Panel - View/Edit */}
    {selectedTask && (
      <TaskDetailPanel
        task={selectedTask}
        projectUuid={projectUuid}
        currentUserUuid={currentUserUuid}
        onClose={onPanelClose}
        onReopened={() => { currentRefetch.current?.(); }}
        onStatusRefused={() => { currentRefetch.current?.(); }}
        urlTab={selectedTab}
        onTabChange={onTabChange}
      />
    )}

    {verifyDrop && loadedScopeKey === scopeKey && (
      <VerifyTaskDialog
        key={verifyDrop.task.uuid}
        open
        onOpenChange={(open) => !open && setVerifyDrops((previous) => previous.filter((drop) => drop !== verifyDrop))}
        taskUuid={verifyDrop.task.uuid}
        taskTitle={verifyDrop.task.title}
        scope={verifyDrop.task.acceptanceCriteriaItems ? toAcceptanceScope(verifyDrop.task.acceptanceCriteriaItems) : null}
        reviewNotice={verifyDrop.reviewNotice}
        onConfirm={async () => {
          const result = await verifyTaskAction(verifyDrop.task.uuid, verifyDrop.task.status);
          if (!result.success && result.reason === "statusChanged") {
            currentRefetch.current?.();
            return { ...result, error: t("tasks.statusChanged") };
          }
          return result;
        }}
        onSuccess={() => {
          refreshPending();
          setBoard((previous) => ({
            ...previous,
            tasks: previous.tasks.map((row) => row.uuid === verifyDrop.task.uuid ? { ...row, status: "done" } : row),
          }));
          currentRefetch.current?.();
        }}
      />
    )}

    <DependencyBlockedDialog
      blocked={loadedScopeKey === scopeKey ? blockedMove : null}
      onClose={() => setBlockedMove(null)}
      onForced={() => { currentRefetch.current?.(); }}
      onStatusChanged={() => { currentRefetch.current?.(); }}
    />

    {/* Acceptance Criteria Gate Dialog */}
    <Dialog open={loadedScopeKey === scopeKey && gateDialogOpen} onOpenChange={setGateDialogOpen}>
      <DialogContent
        ref={gateDialogContent}
        onOpenAutoFocus={event => {
          event.preventDefault();
          gateDialogDismiss.current?.focus({ preventScroll: true });
        }}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[520px] flex-col gap-0 rounded-2xl p-0"
        onEscapeKeyDown={event => {
          const confirmations = gateDialogContent.current?.querySelectorAll<HTMLElement>('[data-streamdown="link-safety-modal"]');
          if (confirmations?.length) {
            event.preventDefault();
            // Confirmation panels stop keydown propagation. Clicking their backdrops cancels the links.
            confirmations.forEach(confirmation => confirmation.click());
          }
        }}
      >
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4">
          <DialogTitle className="flex items-center gap-2.5">
            <TriangleAlert className="h-5 w-5 text-[#C4574C] dark:text-[#F0897E]" />
            {t("acceptanceCriteria.title")}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            {t("acceptanceCriteria.gateBlocked", { count: gateDialogCriteria.filter(c => c.required && c.status !== "passed").length })}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 pb-4">
          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
            {t("acceptanceCriteria.title")}
          </p>
          {gateDialogCriteria.map((criterion) => (
            <div
              key={criterion.uuid}
              className={`rounded-lg border p-3 space-y-2 ${
                criterion.status === "failed"
                  ? "border-red-200 dark:border-[#5a2a2e] bg-card"
                  : "border-border bg-card"
              }`}
            >
              <div className="flex items-center gap-2">
                <div className={`h-2 w-2 rounded-full shrink-0 ${
                  criterion.status === "failed" ? "bg-[#C4574C]" : "bg-[#F59E0B]"
                }`} />
                <span className="text-xs font-semibold text-foreground">{criterion.description}</span>
              </div>
              <div className="flex items-center gap-2 pl-4">
                <Badge className={`text-[10px] border-0 ${
                  criterion.status === "failed"
                    ? "bg-red-50 text-[#C4574C] dark:bg-[#331619] dark:text-[#F0897E]"
                    : "bg-amber-50 text-[#D97706] dark:bg-[#332a12] dark:text-[#E0B44E]"
                }`}>
                  {t(`acceptanceCriteria.status.${criterion.status}`)}
                </Badge>
                <Badge className="text-[10px] border-0 bg-background text-muted-foreground">
                  {criterion.required ? t("acceptanceCriteria.required") : t("acceptanceCriteria.optional")}
                </Badge>
                {!criterion.evidence && (
                  <span className="text-[10px] italic text-muted-foreground">
                    {t("acceptanceCriteria.noEvidence")}
                  </span>
                )}
              </div>
              <CriterionEvidence
                label={t("acceptanceCriteria.verifyEvidence")}
                content={criterion.evidence}
                className="ml-4 rounded-md bg-red-50 dark:bg-[#331619] [&_[data-streamdown=table-wrapper]_button[title='View_fullscreen']]:hidden"
              />
            </div>
          ))}
        </div>

        <DialogFooter className="shrink-0 border-t border-[#E5E2DC] dark:border-[#2a2a2e] px-6 py-4">
          <Button
            ref={gateDialogDismiss}
            className="rounded-lg bg-[#C4574C] hover:bg-[#A3433A] text-white"
            onClick={() => setGateDialogOpen(false)}
          >
            {t("acceptanceCriteria.dismiss")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    </>
  );
}
