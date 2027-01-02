"use client";

import { activityActorName } from "@/lib/activity-text";
import { CriterionEvidence } from "@/components/criterion-evidence";
import { useState, useEffect, useLayoutEffect, useId, useCallback, useRef } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { X, Pencil, CheckCircle, Play, Eye, Send, FileText, Loader2, Check, Trash2, GitBranch, Plus, ArrowLeft, ArrowRight, Activity as ActivityIcon, CircleCheck, Timer, CircleX, AlertTriangle, Lightbulb, RotateCcw, Ban } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DeploymentBadge } from "@/components/deployment-badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { AssigneeSection } from "@/app/(dashboard)/projects/[uuid]/dashboard/panels/assignee-section";
import { isAssignedToActor } from "@/lib/assignee-identity";
import { BLOCKED_SURFACE, BLOCKED_TEXT, type TaskBlock } from "@/lib/task-block";
import { DependencyBlockedDialog, type BlockedStart } from "./dependency-blocked-dialog";
import { updateTaskStatusAction, verifyTaskAction, createTaskAction, updateTaskFieldsAction, deleteTaskAction, getTaskIdeaOptionsAction } from "./[taskUuid]/actions";
import { moveTaskToColumnAction } from "./actions";
import { HiddenTaskLine } from "./hidden-task-line";
import { isHiddenTaskLink, visibleTaskLinks } from "@/lib/task-links";
import type { TaskBlocker, TaskDependencyInfo, TaskLink } from "@/services/task.service";
import { canReopenTask } from "@/services/task-completion";
import { TaskBlockSection } from "./task-block-section";
import { useTaskBlock } from "./use-task-block";
import { markCriteriaAction, selfCheckCriteriaAction, resetCriterionAction } from "./[taskUuid]/criteria-actions";
import { UnifiedComments } from "@/components/unified-comments";
import { BranchesSection } from "@/components/branches/branches-section";
import { TaskSetSection } from "@/components/task-sets/task-set-section";
import type { TaskSetOfTask } from "@/services/task-set-view.service";
import { ReferencesSection } from "@/components/references-section";
import { QuestionRoundsSection } from "@/components/question-rounds-section";
import { ApprovalRequestsSection } from "@/components/approval-requests-section";
import { OpenRoundSubmitTooltip } from "@/components/open-round-submit-tooltip";
import { getTaskActivitiesAction } from "./[taskUuid]/activity-actions";
import type { ActivityResponse, TaskVerifier } from "@/services/activity.service";
import {
  getTaskSourceAction,
  getTaskIdeaSourceAction,
  type ProposalSource,
  type IdeaSource,
} from "./[taskUuid]/source-actions";
import { ChorusLink } from "@/components/chorus-link";
import { MarkdownContent } from "@/components/markdown-content";
import { ContentWithMentions } from "@/components/mention-renderer";
import {
  AcceptanceCriteriaEditor,
  acCriteriaChanged,
  type AcceptanceCriteriaItemDraft,
} from "@/components/acceptance-criteria-editor";
import { AssignTaskModal } from "./assign-task-modal";
import { UseSwarmButton } from "@/components/swarm/use-swarm-button";
import { VerifyTaskDialog } from "@/components/verify-task-dialog";
import { toAcceptanceScope } from "@/lib/approval-scope";
import {
  getTaskDependenciesAction,
  addTaskDependencyAction,
  removeTaskDependencyAction,
  getProjectTasksForDependencyAction,
} from "./[taskUuid]/dependency-actions";
import { getTaskSessionsAction } from "./session-actions";
import type { TaskSessionInfo } from "@/services/session.service";
import { formatDateTime } from "@/lib/format-date";
import { clientLogger } from "@/lib/logger-client";
import { useCanEditProject } from "@/contexts/project-access-context";
import { usePendingCount } from "@/contexts/pending-count-context";
import { TASK_PANEL_STATUS_COLORS, TASK_STATUS_KEYS } from "@/lib/task-status-style";
import { motion } from "framer-motion";
import { fadeIn } from "@/lib/animation";
import { PanelResizeHandle } from "@/components/panel-resize-handle";
import { changedText, isChangedSinceLoaded } from "@/lib/edit-form";
import { TASK_STORY_POINTS_MAX, TASK_STORY_POINTS_MIN } from "@/lib/task-story-points";
import { resizablePanelStyle, useResizablePanelWidth, PANEL_DEFAULT_WIDTH_CLASS } from "@/hooks/use-resizable-panel-width";
import {
  isTaskPanelTab,
  resolveTaskPanelTab,
  type TaskPanelTab,
} from "@/lib/task-panel-tab";

interface AcceptanceCriterionItem {
  uuid: string;
  description: string;
  required: boolean;
  devStatus: string;
  devEvidence: string | null;
  status: string;
  evidence: string | null;
  // When each mark was set. The edit form sends them back, so the server can tell that the marks changed.
  markedAt?: string | null;
  devMarkedAt?: string | null;
  sortOrder: number;
}

interface AcceptanceSummaryData {
  total: number;
  required: number;
  passed: number;
  failed: number;
  pending: number;
  requiredPassed: number;
  requiredFailed: number;
  requiredPending: number;
}

interface Task {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  storyPoints: number | null;
  isDeploy?: boolean;
  acceptanceCriteria?: string | null;
  acceptanceCriteriaItems?: AcceptanceCriterionItem[];
  acceptanceStatus?: string;
  acceptanceSummary?: AcceptanceSummaryData;
  proposalUuid: string | null;
  // Direct Idea link for Quick Tasks (Task.ideaUuid); null for proposal tasks.
  ideaUuid?: string | null;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    avatarSeed?: string | null;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
    // Present only when type === "agent_instance": the pinned (host, cwd) place +
    // owning agent uuid (for rendering the instance and the ownership check).
    instance?: { agentUuid: string; host: string; cwd: string | null };
  } | null;
  dependsOn?: TaskLink[];
  dependedBy?: TaskLink[];
  block?: TaskBlock | null;
}

interface TaskDetailPanelProps {
  task: Task | null;
  projectUuid: string;
  currentUserUuid: string;
  mode?: "overlay" | "sidebyside";
  onClose: () => void;
  onCreated?: () => void;
  onDependencyChange?: () => void;
  /** Called after a successful reopen, so a host that loads its own tasks can reload them without a live event. */
  onReopened?: () => void;
  /** Called when an action is refused over the task's status, so a host that fetched `task` itself can reload it. */
  onStatusRefused?: () => void;
  onBack?: () => void;
  /** The `?tab=` value from the host's panel URL, when the host owns one. */
  urlTab?: string | null;
  /** Called on a user tab switch so the host can sync `?tab=`. */
  onTabChange?: (tab: TaskPanelTab) => void;
}

// Status color configuration
const statusColors = TASK_PANEL_STATUS_COLORS;

// Status to i18n key mapping
const statusI18nKeys = TASK_STATUS_KEYS;

// Priority color configuration
const priorityColors: Record<string, string> = {
  low: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
  medium: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  high: "bg-[#FEE2E2] dark:bg-[#331619] text-[#D32F2F] dark:text-[#F08078]",
  critical: "bg-[#FFCDD2] dark:bg-[#3a181c] text-[#B71C1C] dark:text-[#F08078]",
};

// Priority to i18n key mapping
const priorityI18nKeys: Record<string, string> = {
  low: "lowPriority",
  medium: "mediumPriority",
  high: "highPriority",
  critical: "criticalPriority",
};

// Radix Select items cannot use "" as a value — sentinel for "no linked idea".
const NO_IDEA_VALUE = "__none__";

// Format relative time
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatRelativeTime(dateString: string, t: any): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return t("time.justNow");
  if (diffMins < 60) return t("time.minutesAgo", { minutes: diffMins });
  if (diffHours < 24) return t("time.hoursAgo", { hours: diffHours });
  if (diffDays < 7) return t("time.daysAgo", { days: diffDays });
  return formatDateTime(date);
}

// Activity dot color
function getActivityDotColor(action: string): string {
  switch (action) {
    case "task_created":
      return "bg-primary";
    case "task_assigned":
    case "task_claimed":
      return "bg-[#1976D2]";
    case "task_started":
      return "bg-[#5A9E6F]";
    case "task_submitted":
      return "bg-[#7B1FA2]";
    case "task_completed":
    case "task_verified":
      return "bg-[#00796B]";
    case "handed_off":
      return "bg-[#1976D2] dark:bg-[#5AA9F0]";
    case "released":
    case "task_released":
      return "bg-[#E65100] dark:bg-[#F0A050]";
    case "blocked":
    case "block_changed":
      return "bg-[#B33C00] dark:bg-[#F0A050]";
    case "unblocked":
      return "bg-[#5A9E6F] dark:bg-[#6FD19A]";
    default:
      return "bg-muted-foreground";
  }
}

const storedText = (entry: unknown) => (typeof entry === "string" && entry.trim() ? entry.trim() : null);

/** What an activity stored with it. Older rows store nothing, or a JSON string. */
function storedValue(activity: ActivityResponse): Record<string, unknown> {
  let value: unknown = activity.value;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  return (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
}

function handoffValue(activity: ActivityResponse): { from: string | null; to: string | null } {
  const stored = storedValue(activity);
  return { from: storedText(stored.previousAssigneeName), to: storedText(stored.assigneeName) };
}

/** The old and the new set of a task that was moved. An activity of another shape has neither. */
function setChange(activity: ActivityResponse) {
  const stored = storedValue(activity);
  const set = (entry: unknown) => {
    const { position, title } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    return typeof position === "number" && typeof title === "string" ? { position, title } : null;
  };
  return { from: set(stored.from), to: set(stored.to) };
}

/** The lines under an Activity line: the reason of a hand-off, release or block, then whom a block waits for and until when. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function activityDetails(activity: ActivityResponse, t: any): string[] {
  if (!["handed_off", "released", "blocked", "block_changed"].includes(activity.action)) return [];
  const stored = storedValue(activity);
  const reason = storedText(stored.reason);
  const name = storedText((stored.waitingOn as { name?: unknown } | null | undefined)?.name);
  const until = storedText(stored.until);
  const waiting = [
    name && t("activity.taskBlockWaitingOn", { name }),
    until && t("activity.taskBlockUntil", { time: formatDateTime(until) }),
  ].filter(Boolean).join(" · ");
  return [reason && t("activity.taskHandoffReason", { reason }), waiting].filter(Boolean);
}

// Format Activity message
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatActivityMessage(activity: ActivityResponse, t: any): string {
  const name = activityActorName(activity, t);
  const actorName = activity.sessionName ? `${name} / ${activity.sessionName}` : name;
  const { action } = activity;

  switch (action) {
    case "task_created":
      return t("activity.taskCreated", { actor: actorName });
    case "assigned":
      return t("activity.taskAssignedBy", { actor: actorName });
    case "task_assigned":
      return t("activity.taskAssigned", { actor: actorName });
    case "task_claimed":
      return t("activity.taskClaimed", { actor: actorName });
    case "task_started":
      return t("activity.taskStarted", { actor: actorName });
    case "task_submitted":
      return t("activity.taskSubmitted", { actor: actorName });
    case "task_completed":
    case "task_verified":
      return t("activity.taskCompleted", { actor: actorName });
    case "handed_off": {
      const { from, to } = handoffValue(activity);
      if (!to) return `${actorName}: ${action}`;
      return from
        ? t("activity.taskHandedOff", { actor: actorName, from, to })
        : t("activity.taskHandedOffTo", { actor: actorName, to });
    }
    // A release of an assigned task stores no previous owner.
    case "released":
    case "task_released": {
      const { from } = handoffValue(activity);
      return from
        ? t("activity.taskReleasedFrom", { actor: actorName, from })
        : t("activity.taskReleased", { actor: actorName });
    }
    case "blocked":
      return t("activity.taskBlocked", { actor: actorName });
    case "block_changed":
      return t("activity.taskBlockChanged", { actor: actorName });
    case "unblocked": {
      const { reason, pullRequest } = storedValue(activity);
      if (reason === "pull_request_merged" && typeof pullRequest === "string") return t("activity.taskUnblockedByMerge", { pullRequest });
      return reason === "end_time" ? t("activity.taskUnblockedAtEndTime") : t("activity.taskUnblocked", { actor: actorName });
    }
    case "task_status_changed":
      return t("activity.taskStatusChanged", { actor: actorName });
    case "task_set_changed": {
      const { from, to } = setChange(activity);
      if (!to) return `${actorName}: ${action}`;
      return from
        ? t("activity.taskSetChanged", { actor: actorName, fromPosition: from.position, fromTitle: from.title, toPosition: to.position, toTitle: to.title })
        : t("activity.taskSetPut", { actor: actorName, toPosition: to.position, toTitle: to.title });
    }
    case "approval_requested":
      return t("activity.approvalRequested", { actor: actorName });
    case "approval_answered":
      return t("activity.approvalAnswered", { actor: actorName });
    case "approval_withdrawn":
      return t("activity.approvalWithdrawn", { actor: actorName });
    default:
      return `${actorName}: ${action}`;
  }
}

export function TaskDetailPanel({
  task,
  projectUuid,
  currentUserUuid,
  mode = "overlay",
  onClose,
  onCreated,
  onDependencyChange,
  onReopened,
  onStatusRefused,
  onBack,
  urlTab,
  onTabChange,
}: TaskDetailPanelProps) {
  const t = useTranslations();
  const router = useRouter();
  // A status change can add this task to the Pending list or take it out.
  const { refreshAll: refreshPending } = usePendingCount();
  // A save can end after the person has closed the panel or gone to another page. `onClose` sets the
  // address of the page the panel is on, which would bring them back to it. So after a save the panel
  // closes only while it is shown and the browser is still at the address it was opened at: the Back
  // button changes the address at once, while this page can stay on the screen until the save ends.
  const shownAt = useRef<string | null>(null);
  useEffect(() => {
    shownAt.current = window.location.pathname;
    return () => {
      shownAt.current = null;
    };
  }, []);
  const closeAfterSave = () => {
    if (shownAt.current === window.location.pathname) onClose();
  };
  // Project Viewers are read-only: hide edit / status / assign / delete /
  // dependency / criteria-marking affordances (server rejects them anyway).
  const canEdit = useCanEditProject();

  // Track whether the initial slide-in animation has completed
  const panelWidth = useResizablePanelWidth({ pair: mode === "sidebyside" ? "inner" : undefined });
  const panelId = useId();
  const [hasAnimated, setHasAnimated] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setHasAnimated(true), 300);
    return () => clearTimeout(timer);
  }, []);

  const [isLoading, setIsLoading] = useState(false);
  // Tagged with its task so a switch reads undefined (Submit disabled) until that task's first lookup.
  const [openRoundState, setOpenRoundState] = useState<{ taskUuid: string; roundNumber: number | null } | null>(null);
  const openRound = openRoundState && openRoundState.taskUuid === task?.uuid ? openRoundState.roundNumber : undefined;
  const taskUuidForRound = task?.uuid;
  const handleOpenRoundChange = useCallback(
    (roundNumber: number | null) => { if (taskUuidForRound) setOpenRoundState({ taskUuid: taskUuidForRound, roundNumber }); },
    [taskUuidForRound]
  );
  const taskUuid = task?.uuid;
  const { block, isFinished, showSaved } = useTaskBlock(task, projectUuid);
  const blockKey = JSON.stringify(block);

  const [activities, setActivities] = useState<ActivityResponse[]>([]);
  const [isLoadingActivities, setIsLoadingActivities] = useState(true);
  const [verifier, setVerifier] = useState<TaskVerifier | null>(null);
  const [source, setSource] = useState<ProposalSource | null>(null);
  const [ideaSource, setIdeaSource] = useState<IdeaSource | null>(null);
  const [showAssignModal, setShowAssignModal] = useState(false);

  // Dependency state
  const [dependsOn, setDependsOn] = useState<TaskLink[]>([]);
  const [dependedBy, setDependedBy] = useState<TaskLink[]>([]);
  const [isLoadingDeps, setIsLoadingDeps] = useState(false);
  const [allProjectTasks, setAllProjectTasks] = useState<TaskDependencyInfo[]>([]);
  const [depError, setDepError] = useState<string | null>(null);

  // Active workers (sessions)
  const [activeWorkers, setActiveWorkers] = useState<TaskSessionInfo[]>([]);

  // Pending dependencies for create mode (stored locally until task is created)
  const [pendingDeps, setPendingDeps] = useState<TaskDependencyInfo[]>([]);

  // Edit / Create mode state
  const isCreateMode = task === null;
  const [isEditing, setIsEditing] = useState(isCreateMode);
  const [editTitle, setEditTitle] = useState(task?.title || "");
  const [editDescription, setEditDescription] = useState(task?.description || "");
  const [editPriority, setEditPriority] = useState(task?.priority || "medium");
  const [editIsDeploy, setEditIsDeploy] = useState(task?.isDeploy ?? false);
  const [editStoryPoints, setEditStoryPoints] = useState<string>(
    task?.storyPoints != null ? String(task.storyPoints) : ""
  );
  const [editCriteriaItems, setEditCriteriaItems] = useState<AcceptanceCriteriaItemDraft[]>(
    (task?.acceptanceCriteriaItems ?? []).map((item) => ({
      description: item.description,
      required: item.required ?? true,
    }))
  );
  // Direct Idea link (Quick Tasks only): "" = no link.
  const [editIdeaUuid, setEditIdeaUuid] = useState<string>(task?.ideaUuid ?? "");
  const [ideaOptions, setIdeaOptions] = useState<{ uuid: string; title: string }[]>([]);
  const [ideaOptionsLoaded, setIdeaOptionsLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [activeTab, setActiveTab] = useState<TaskPanelTab>(() => resolveTaskPanelTab(urlTab));
  const [commentCount, setCommentCount] = useState(0);
  const [countTaskUuid, setCountTaskUuid] = useState(task?.uuid);
  if (countTaskUuid !== task?.uuid) {
    setCountTaskUuid(task?.uuid);
    setCommentCount(0);
  }
  useLayoutEffect(() => {
    setActiveTab(resolveTaskPanelTab(urlTab));
  }, [task?.uuid, urlTab]);

  const handleTabChange = (value: string) => {
    if (!isTaskPanelTab(value)) return;
    setActiveTab(value);
    onTabChange?.(value);
  };

  // Ownership check fixed (add-agent-instance-addressing): compare BOTH type AND
  // uuid, not uuid alone. This panel is user-facing, so the current actor is the
  // viewing USER; an `agent_instance` assignment (whose `uuid` is an instance
  // uuid, never a user uuid) is correctly NOT "mine" here — only a `user`
  // assignment matching this user is. The shared helper also covers the agent
  // viewer (treats agent_instance as mine when the instance's agent is the actor)
  // for any future agent-facing reuse, keyed off the assignee's owning agentUuid.
  const isAssignedToMe = isAssignedToActor(task?.assignee ?? null, {
    type: "user",
    uuid: currentUserUuid,
  });
  const canStart = isAssignedToMe && task?.status === "assigned";
  const canMarkToVerify = isAssignedToMe && task?.status === "in_progress";
  const canMarkDone = task?.status === "to_verify";
  const canReopen = task !== null && canReopenTask(task.status);

  // A change of the block or the status adds an activity, so read the list again then.
  const taskStatus = task?.status;
  useEffect(() => {
    setActivities([]);
    setVerifier(null);
    setIsLoadingActivities(true);
  }, [taskUuid]);
  useEffect(() => {
    if (!taskUuid) return;
    let cancelled = false;
    getTaskActivitiesAction(taskUuid).then((result) => {
      if (cancelled) return;
      setActivities(result.activities);
      setVerifier(result.verifier ?? null);
    }).catch((error) => clientLogger.error("Failed to load task activities:", error)).finally(() => {
      if (!cancelled) setIsLoadingActivities(false);
    });
    return () => { cancelled = true; };
  }, [taskUuid, blockKey, taskStatus]);

  // Load source, dependencies and workers
  useEffect(() => {
    if (!task) return;

    async function loadSource() {
      if (task!.proposalUuid) {
        const result = await getTaskSourceAction(task!.proposalUuid);
        setSource(result);
      } else {
        setSource(null);
      }
    }
    async function loadIdeaSource() {
      if (task!.ideaUuid && !task!.proposalUuid) {
        const result = await getTaskIdeaSourceAction(task!.ideaUuid);
        setIdeaSource(result);
      } else {
        setIdeaSource(null);
      }
    }
    async function loadDependencies() {
      setIsLoadingDeps(true);
      const [depsResult, projectTasksResult] = await Promise.all([
        getTaskDependenciesAction(task!.uuid),
        getProjectTasksForDependencyAction(projectUuid),
      ]);
      setDependsOn(depsResult.dependsOn);
      setDependedBy(depsResult.dependedBy);
      setAllProjectTasks(projectTasksResult.tasks);
      setIsLoadingDeps(false);
    }
    async function loadActiveWorkers() {
      const result = await getTaskSessionsAction(task!.uuid);
      if (result.success && result.data) {
        setActiveWorkers(result.data);
      }
    }
    loadSource();
    loadIdeaSource();
    loadDependencies();
    loadActiveWorkers();
  }, [task?.uuid, task?.proposalUuid, task?.ideaUuid, projectUuid]);

  // The Idea link is offered only for Quick Tasks (create mode, or a task with
  // no proposal) — proposal tasks reach their Idea through the proposal.
  const canLinkIdea = isCreateMode || !task?.proposalUuid;

  // Load the project's linkable (non-theme) ideas the first time the form opens.
  useEffect(() => {
    if (!isEditing || !canLinkIdea || ideaOptionsLoaded) return;
    let cancelled = false;
    getTaskIdeaOptionsAction(projectUuid).then((result) => {
      if (cancelled) return;
      setIdeaOptions(result.data);
      setIdeaOptionsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [isEditing, canLinkIdea, ideaOptionsLoaded, projectUuid]);

  // Load project tasks for dependency picker in create mode
  useEffect(() => {
    if (!isCreateMode) return;
    async function loadProjectTasks() {
      const result = await getProjectTasksForDependencyAction(projectUuid);
      setAllProjectTasks(result.tasks);
    }
    loadProjectTasks();
  }, [isCreateMode, projectUuid]);

  // The task as the open form loaded it. The form saves what the user changed since.
  const loadedTask = useRef(task);
  // Another task closes the form. A change to this task leaves an open form and its text alone: the save reports it.
  useEffect(() => {
    if (task?.uuid) {
      setIsEditing(false);
      setEditError(null);
    }
  }, [task?.uuid]);

  const [verifyDialogOpen, setVerifyDialogOpen] = useState(false);

  const [blockedStart, setBlockedStart] = useState<BlockedStart | null>(null);

  const refreshAfterStatusRefusal = () => {
    router.refresh();
    onStatusRefused?.();
  };

  const runStatusAction = async (
    action: () => Promise<{ success: boolean; needsAssignee?: boolean; openItemsPreserved?: boolean; error?: string; openRoundNumber?: number; blockers?: TaskBlocker[]; block?: TaskBlock | null; setWaiting?: TaskSetOfTask; reason?: "statusChanged" | "designTaskStaysFinished" }>,
    refreshOnRefusal = false,
  ) => {
    setIsLoading(true);
    const result = await action();
    setIsLoading(false);
    if (result.success) {
      refreshPending();
      if (result.needsAssignee) toast.info(t(result.openItemsPreserved ? "tasks.needsAssigneeWithOpenItems" : "tasks.needsAssignee"));
      closeAfterSave();
      router.refresh();
    } else if (task && result.blockers) {
      setBlockedStart({ taskUuid: task.uuid, expectedStatus: task.status, title: task.title, blockers: result.blockers, block: result.block, set: result.setWaiting });
    } else {
      toast.error(
        result.openRoundNumber != null ? t("questions.submitBlocked", { number: result.openRoundNumber })
          : result.reason ? t(`tasks.${result.reason}`) : result.error
      );
    }
    if (!result.success && (refreshOnRefusal || result.reason === "statusChanged")) refreshAfterStatusRefusal();
    return result.success;
  };

  const handleStatusChange = async (newStatus: string) => {
    if (task) await runStatusAction(() => updateTaskStatusAction(task.uuid, newStatus, task.status));
  };

  // Same server path as dragging the card from Done to To Do.
  const handleReopen = async () => {
    if (!task) return;
    const reopened = await runStatusAction(() => moveTaskToColumnAction(task.uuid, "todo", projectUuid, task.status), true);
    if (reopened) onReopened?.();
  };

  // The edit form and its error live on Overview.
  const showOverview = () => {
    setActiveTab("overview");
    onTabChange?.("overview");
  };
  const failSave = (message: string) => {
    setEditError(message);
    showOverview();
  };

  const handleStartEdit = () => {
    if (!task) return;
    if (activeTab !== "overview") showOverview();
    loadedTask.current = task;
    setEditTitle(task.title);
    setEditDescription(task.description || "");
    setEditPriority(task.priority);
    setEditIsDeploy(task.isDeploy ?? false);
    setEditStoryPoints(task.storyPoints != null ? String(task.storyPoints) : "");
    setEditCriteriaItems(
      (task.acceptanceCriteriaItems ?? []).map((item) => ({
        description: item.description,
        required: item.required ?? true,
      }))
    );
    setEditIdeaUuid(task.ideaUuid ?? "");
    setEditError(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    if (isCreateMode) {
      onClose();
      return;
    }
    setIsEditing(false);
    if (task) {
      setEditTitle(task.title);
      setEditDescription(task.description || "");
      setEditPriority(task.priority);
      setEditIsDeploy(task.isDeploy ?? false);
      setEditStoryPoints(task.storyPoints != null ? String(task.storyPoints) : "");
      setEditCriteriaItems(
        (task.acceptanceCriteriaItems ?? []).map((item) => ({
          description: item.description,
          required: item.required ?? true,
        }))
      );
      setEditIdeaUuid(task.ideaUuid ?? "");
    }
    setEditError(null);
  };

  const handleSaveEdit = async () => {
    if (!editTitle.trim()) {
      failSave(t("tasks.titleRequired"));
      return;
    }

    setIsSaving(true);
    setEditError(null);

    const storyPointsValue = editStoryPoints.trim() ? parseFloat(editStoryPoints) : null;

    if (isCreateMode) {
      const result = await createTaskAction({
        projectUuid,
        title: editTitle.trim(),
        description: editDescription.trim() || undefined,
        priority: editPriority,
        storyPoints: storyPointsValue,
        isDeploy: editIsDeploy,
        acceptanceCriteria: null,
        acceptanceCriteriaItems: editCriteriaItems.filter((item) => item.description.trim().length > 0),
        ideaUuid: editIdeaUuid || null,
      });

      setIsSaving(false);

      if (result.success) {
        // Add pending dependencies after task creation
        if (pendingDeps.length > 0 && result.taskUuid) {
          await Promise.all(
            pendingDeps.map((dep) => addTaskDependencyAction(result.taskUuid!, dep.uuid))
          );
          onDependencyChange?.();
        }
        onCreated?.();
        closeAfterSave();
        router.refresh();
      } else {
        failSave(result.error || t("tasks.createFailed"));
      }
    } else {
      // Every field is compared with the task as the form loaded it, and sent only when the user changed it.
      const loaded = loadedTask.current!;
      const loadedCriteria = loaded.acceptanceCriteriaItems ?? [];
      // Compute change-detection on structured AC: only send the new items
      // when they actually differ from the loaded items, so unchanged
      // saves preserve dev/admin verification marks. Filter blank rows first
      // because the editor allows in-progress empty inputs.
      const originalItems: AcceptanceCriteriaItemDraft[] = loadedCriteria.map(
        (item) => ({ description: item.description, required: item.required ?? true })
      );
      const filteredEdited = editCriteriaItems.filter(
        (item) => item.description.trim().length > 0
      );
      const acChanged = acCriteriaChanged(originalItems, filteredEdited);

      // Empty-set guard: if the user wiped all AC, surface the existing
      // required-AC validation message inline rather than letting the server
      // reject with a 500.
      if (acChanged && filteredEdited.length === 0) {
        setIsSaving(false);
        failSave(t("acceptanceCriteria.atLeastOneRequired"));
        return;
      }

      // Only send the Idea link when it changed (null clears it); proposal
      // tasks never send it.
      const nextIdeaUuid = editIdeaUuid || null;
      const ideaChanged = canLinkIdea && nextIdeaUuid !== (loaded.ideaUuid ?? null);
      const title = editTitle.trim();
      const titleChanged = title !== loaded.title;
      const description = changedText(loaded.description, editDescription);

      const result = await updateTaskFieldsAction({
        taskUuid: loaded.uuid,
        projectUuid,
        ...(titleChanged ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(editPriority !== loaded.priority ? { priority: editPriority } : {}),
        ...(storyPointsValue !== (loaded.storyPoints ?? null) ? { storyPoints: storyPointsValue } : {}),
        ...(editIsDeploy !== (loaded.isDeploy ?? false) ? { isDeploy: editIsDeploy } : {}),
        ...(ideaChanged ? { ideaUuid: nextIdeaUuid } : {}),
        ...(acChanged
          ? {
              acceptanceCriteriaItems: filteredEdited.map((item) => ({
                description: item.description.trim(),
                required: item.required,
              })),
            }
          : {}),
        // The server compares a loaded value only with a change to it.
        ...(titleChanged || description !== undefined || acChanged
          ? {
              loaded: {
                ...(titleChanged ? { title: loaded.title } : {}),
                // A missing text is sent as null, so that it is still compared.
                ...(description !== undefined ? { description: loaded.description ?? null } : {}),
                ...(acChanged
                  ? {
                      criteria: loadedCriteria.map((item) => ({
                        uuid: item.uuid,
                        description: item.description,
                        required: item.required,
                        status: item.status,
                        devStatus: item.devStatus,
                        markedAt: item.markedAt ?? null,
                        devMarkedAt: item.devMarkedAt ?? null,
                      })),
                    }
                  : {}),
              },
            }
          : {}),
      });

      setIsSaving(false);

      if (result.success) {
        setIsEditing(false);
        router.refresh();
      } else {
        failSave(isChangedSinceLoaded(result) ? t("tasks.changedSinceLoaded") : result.error || t("tasks.updateFailed"));
      }
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    setIsDeleting(true);
    const result = await deleteTaskAction(task.uuid, projectUuid);
    setIsDeleting(false);

    if (result.success) {
      closeAfterSave();
      router.refresh();
    }
  };

  const handleAddDependency = async (dependsOnUuid: string) => {
    if (!task) return;
    setDepError(null);
    const result = await addTaskDependencyAction(task.uuid, dependsOnUuid);
    if (result.success) {
      const addedTask = allProjectTasks.find(t => t.uuid === dependsOnUuid);
      if (addedTask) {
        setDependsOn(prev => [...prev, addedTask]);
      }
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToAddDep"));
    }
  };

  const handleRemoveDependency = async (dependsOnUuid: string) => {
    if (!task) return;
    setDepError(null);
    const result = await removeTaskDependencyAction(task.uuid, dependsOnUuid);
    if (result.success) {
      setDependsOn(prev => prev.filter(d => isHiddenTaskLink(d) || d.uuid !== dependsOnUuid));
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToRemoveDep"));
    }
  };

  const handleRemoveDependedBy = async (taskUuid: string) => {
    if (!task) return;
    setDepError(null);
    // Reverse: the other task depends on us, so remove from the other task's perspective
    const result = await removeTaskDependencyAction(taskUuid, task.uuid);
    if (result.success) {
      setDependedBy(prev => prev.filter(d => isHiddenTaskLink(d) || d.uuid !== taskUuid));
      onDependencyChange?.();
    } else {
      setDepError(result.error || t("tasks.failedToRemoveDep"));
    }
  };

  // Available tasks for dependency dropdown (filter out self and already-dependent tasks)
  const availableDepsForAdd = allProjectTasks.filter(
    t => t.uuid !== task?.uuid && !visibleTaskLinks(dependsOn).some(d => d.uuid === t.uuid)
  );

  // Available tasks for create mode dependency picker
  const availableDepsForCreate = allProjectTasks.filter(
    t => !pendingDeps.some(d => d.uuid === t.uuid)
  );

  // Render the edit/create form
  const renderEditForm = () => (
    <div className="space-y-5">
      {editError && (
        <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {editError}
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="edit-title" className="text-[13px] font-medium text-foreground">
          {t("tasks.titleLabel")}
        </Label>
        <Input
          id="edit-title"
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          className="border-border text-sm focus-visible:ring-primary"
          autoFocus
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-description" className="text-[13px] font-medium text-foreground">
          {t("tasks.descriptionLabel")}
        </Label>
        <Textarea
          id="edit-description"
          value={editDescription}
          onChange={(e) => setEditDescription(e.target.value)}
          rows={4}
          className="border-border text-sm resize-none focus-visible:ring-primary"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-priority" className="text-[13px] font-medium text-foreground">
          {t("tasks.priorityLabel")}
        </Label>
        <Select value={editPriority} onValueChange={setEditPriority}>
          <SelectTrigger className="border-border text-sm focus:ring-primary">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">{t("priority.low")}</SelectItem>
            <SelectItem value="medium">{t("priority.medium")}</SelectItem>
            <SelectItem value="high">{t("priority.high")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="edit-story-points" className="text-[13px] font-medium text-foreground">
          {t("tasks.storyPointsLabel")}
        </Label>
        <Input
          id="edit-story-points"
          type="number"
          min={TASK_STORY_POINTS_MIN}
          max={TASK_STORY_POINTS_MAX}
          step="0.5"
          value={editStoryPoints}
          onChange={(e) => setEditStoryPoints(e.target.value)}
          className="border-border text-sm focus-visible:ring-primary"
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <Switch
            id={`${panelId}-deployment`}
            aria-describedby={`${panelId}-deployment-hint`}
            checked={editIsDeploy}
            onCheckedChange={setEditIsDeploy}
            disabled={isSaving}
          />
          <Label htmlFor={`${panelId}-deployment`}>{t("common.deployment")}</Label>
        </div>
        <p id={`${panelId}-deployment-hint`} className="text-xs text-muted-foreground">
          {t("tasks.deploymentHint")}
        </p>
      </div>

      {canLinkIdea && (
        <div className="space-y-2">
          <Label htmlFor="edit-idea" className="text-[13px] font-medium text-foreground">
            {t("tasks.ideaLink.label")}
          </Label>
          <Select
            value={editIdeaUuid || NO_IDEA_VALUE}
            onValueChange={(value) => setEditIdeaUuid(value === NO_IDEA_VALUE ? "" : value)}
          >
            <SelectTrigger id="edit-idea" className="border-border text-sm focus:ring-primary">
              <SelectValue placeholder={t("tasks.ideaLink.none")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_IDEA_VALUE}>
                <span className="text-muted-foreground">{t("tasks.ideaLink.none")}</span>
              </SelectItem>
              {/* Keep the current link selectable even if it is outside the loaded options. */}
              {editIdeaUuid && !ideaOptions.some((idea) => idea.uuid === editIdeaUuid) && (
                <SelectItem value={editIdeaUuid}>
                  <span className="truncate">
                    {ideaSource?.uuid === editIdeaUuid ? ideaSource.title : t("tasks.ideaLink.current")}
                  </span>
                </SelectItem>
              )}
              {ideaOptions.map((idea) => (
                <SelectItem key={idea.uuid} value={idea.uuid}>
                  <span className="truncate">{idea.title}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("tasks.ideaLink.hint")}</p>
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-[13px] font-medium text-foreground">
          {t("acceptanceCriteria.title")}
        </Label>
        <AcceptanceCriteriaEditor
          items={editCriteriaItems}
          onChange={setEditCriteriaItems}
        />
      </div>

      {/* Dependency picker for create mode */}
      {isCreateMode && (
        <div className="space-y-2">
          <Label className="text-[13px] font-medium text-foreground">
            {t("tasks.dependencies")}
          </Label>

          {/* Selected pending deps */}
          {pendingDeps.length > 0 && (
            <div className="space-y-1.5">
              {pendingDeps.map((dep) => (
                <div
                  key={dep.uuid}
                  className="group flex items-center justify-between rounded-lg bg-background p-2.5"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span className="text-xs text-foreground truncate">{dep.title}</span>
                    <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                      {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                    onClick={() => setPendingDeps(prev => prev.filter(d => d.uuid !== dep.uuid))}
                  >
                    <X className="h-3.5 w-3.5 text-muted-foreground hover:text-[#D32F2F]" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          {/* Add dependency select */}
          {availableDepsForCreate.length > 0 && (
            <Select
              key={pendingDeps.length}
              onValueChange={(uuid) => {
                const found = allProjectTasks.find(t => t.uuid === uuid);
                if (found) {
                  setPendingDeps(prev => [...prev, found]);
                }
              }}
            >
              <SelectTrigger className="h-8 border-border text-xs text-muted-foreground focus:ring-primary">
                <div className="flex items-center gap-1.5">
                  <Plus className="h-3 w-3" />
                  <SelectValue placeholder={t("tasks.addDependency")} />
                </div>
              </SelectTrigger>
              <SelectContent>
                {availableDepsForCreate.map((t) => (
                  <SelectItem key={t.uuid} value={t.uuid}>
                    <span className="truncate">{t.title}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}
    </div>
  );

  const isSideBySide = mode === "sidebyside";

  return (
    <>
      {/* Backdrop — only in overlay mode (sidebyside uses parent's backdrop) */}
      {!isSideBySide && (
        <div
          className="fixed inset-0 z-40 bg-black/20"
          onClick={onClose}
        />
      )}

      {/* Panel — full width below md; from md up the shared resizable width. */}
      <div
        id={panelId}
        className={`fixed top-14 md:top-0 flex h-[calc(100%-3.5rem)] md:h-full w-full ${PANEL_DEFAULT_WIDTH_CLASS} flex-col bg-card shadow-xl border-l border-border ${
          isSideBySide
            ? `z-40 ${hasAnimated ? "" : "animate-in slide-in-from-right duration-300"}`
            : `z-50 right-0 ${hasAnimated ? "" : "animate-in slide-in-from-right duration-300"}`
        }`}
        style={resizablePanelStyle(panelWidth, isSideBySide)}
      >
        {panelWidth.isResizable && <PanelResizeHandle {...panelWidth.handleProps} aria-controls={panelId} />}
        {/* Panel Header */}
        <div className="flex items-center justify-between border-b border-secondary px-6 py-5">
          {onBack && (
            <Button
              variant="ghost"
              size="icon"
              className="mr-2 h-8 w-8 shrink-0"
              onClick={onBack}
            >
              <ArrowLeft className="h-4 w-4 text-muted-foreground" />
            </Button>
          )}
          <div className="flex-1 min-w-0">
            {isEditing ? (
              <h2 className="text-base font-semibold text-foreground">
                {isCreateMode ? t("tasks.createTaskTitle") : t("tasks.editTask")}
              </h2>
            ) : task ? (
              <>
                <h2 className="text-base font-semibold text-foreground truncate">
                  {task.title}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <Badge className={statusColors[task.status] || ""}>
                    {t(`status.${statusI18nKeys[task.status] || task.status}`)}
                  </Badge>
                  <Badge className={priorityColors[task.priority] || ""}>
                    {t(`priority.${priorityI18nKeys[task.priority] || task.priority}`)}
                  </Badge>
                  {block && (
                    <Badge className={`${BLOCKED_SURFACE} ${BLOCKED_TEXT}`}>
                      <Ban aria-hidden />
                      {t("tasks.block.title")}
                    </Badge>
                  )}
                  {task.isDeploy && <DeploymentBadge />}
                  {task.storyPoints != null && task.storyPoints > 0 && (
                    <span className="rounded bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      {task.storyPoints}h
                    </span>
                  )}
                </div>
                {task.status === "done" && verifier && (
                  <p data-testid="task-verified-by" className="mt-1.5 text-xs text-muted-foreground">
                    {verifier.ownerName
                      ? t("tasks.verifiedByOnDelegation", { name: verifier.name, owner: verifier.ownerName })
                      : t("tasks.verifiedBy", { name: verifier.name })}
                  </p>
                )}
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-2 ml-4">
            {task && !isEditing && canEdit && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-border text-foreground"
                onClick={handleStartEdit}
              >
                <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs">{t("common.edit")}</span>
              </Button>
            )}
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8 border-border"
              onClick={isEditing && !isCreateMode ? handleCancelEdit : onClose}
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
        </div>

        {/* Panel Body - tabbed when viewing or editing an existing task */}
        {task ? (
          <Tabs value={activeTab} onValueChange={handleTabChange} className="flex flex-1 min-h-0 flex-col gap-0">
            <div className="border-b border-secondary px-6 py-2.5">
              <TabsList className="w-full">
                <TabsTrigger value="overview" className="flex-1">
                  {t("tasks.tabs.overview")}
                </TabsTrigger>
                <TabsTrigger value="activity" className="flex-1">
                  {t("tasks.tabs.activity")}
                  {commentCount > 0 && (
                    <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-secondary px-1 text-[10px] font-semibold leading-none text-muted-foreground">
                      {commentCount}
                    </span>
                  )}
                </TabsTrigger>
              </TabsList>
            </div>
            {/* forceMount keeps both tabs mounted so edits and loaded comments survive a switch. */}
            <TabsContent value="overview" forceMount className="flex min-h-0 flex-col data-[state=inactive]:hidden">
              <ScrollArea className="flex-1 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block">
                <div className="px-6 py-5">
                  {isEditing ? (
                    renderEditForm()
                  ) : (
                    <motion.div variants={fadeIn} initial="initial" animate="animate">
                      <AssigneeSection
                        assignee={task.assignee}
                        assignedAt={task.assignee?.assignedAt}
                        editable={canEdit && task.status !== "done" && task.status !== "closed"}
                        onReassign={() => setShowAssignModal(true)}
                      />

                      {!isFinished && (
                        <TaskBlockSection
                          key={`block-${task.uuid}`}
                          taskUuid={task.uuid}
                          block={block}
                          canEdit={canEdit}
                          onChange={(next) => {
                            showSaved(next);
                            router.refresh();
                          }}
                        />
                      )}

                      {/* Active Workers Section */}
                      {activeWorkers.length > 0 && (
                        <div className="mt-5">
                          <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            {t("sessions.activeWorkers")}
                          </label>
                          <div className="mt-2 space-y-1.5">
                            {activeWorkers.map((worker) => (
                              <div
                                key={worker.sessionUuid}
                                className="flex items-center gap-2.5 rounded-lg bg-background p-2.5"
                              >
                                <div className="relative flex-shrink-0">
                                  <AgentAvatar name={worker.agentName} size={28} className="rounded-full" />
                                  <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-green-500 ring-2 ring-background" />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-xs font-medium text-foreground truncate">
                                    {worker.sessionName}
                                  </div>
                                  <div className="text-[10px] text-muted-foreground">
                                    {worker.agentName} · {formatRelativeTime(worker.checkinAt, t)}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {task.uuid && (
                        <ApprovalRequestsSection targetType="task" targetUuid={task.uuid} className="mt-5" />
                      )}

                      {task.uuid && (
                        <QuestionRoundsSection
                          key={task.uuid}
                          targetType="task"
                          targetUuid={task.uuid}
                          className="mt-5"
                          onOpenRoundChange={handleOpenRoundChange}
                        />
                      )}

                      {/* Description Section */}
                      <div className="mt-5">
                        <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("common.description")}
                        </label>
                        <div className="mt-2">
                          {task.description ? (
                            <div className="prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground">
                              <MarkdownContent>{task.description}</MarkdownContent>
                            </div>
                          ) : (
                            <p className="text-sm italic text-muted-foreground">{t("common.noDescription")}</p>
                          )}
                        </div>
                      </div>

                      {/* The task's set, with what it waits for */}
                      <TaskSetSection key={`set-${task.uuid}`} taskUuid={task.uuid} className="mt-5">
                        <label className="mb-2 block text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("taskSets.task.title")}
                        </label>
                      </TaskSetSection>

                      {/* Acceptance Criteria Section - legacy only (structured criteria shown below dependencies) */}
                      {task.acceptanceCriteria && !(task.acceptanceCriteriaItems && task.acceptanceCriteriaItems.length > 0) && (
                        <div className="mt-5">
                          <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            {t("tasks.acceptanceCriteria")}
                          </label>
                          <div className="mt-2">
                            <div className="prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground">
                              <MarkdownContent>{task.acceptanceCriteria}</MarkdownContent>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Idea Section - Quick Task directly linked to an Idea */}
                      {ideaSource && (
                        <div className="mt-5">
                          <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            {t("tasks.ideaLink.sourceLabel")}
                          </label>
                          <ChorusLink
                            href={`/projects/${projectUuid}/dashboard?panel=${ideaSource.uuid}`}
                            className="mt-2 flex items-center justify-between rounded-lg bg-background p-3 hover:bg-[#F0EDE5] dark:hover:bg-[#26241f] transition-colors"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Lightbulb className="h-3.5 w-3.5 shrink-0 text-primary" />
                              <span className="truncate text-xs text-foreground">{ideaSource.title}</span>
                            </div>
                          </ChorusLink>
                        </div>
                      )}

                      {/* Source Section - only show if from proposal */}
                      {source && (
                        <div className="mt-5">
                          <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            {t("common.source")}
                          </label>
                          <ChorusLink
                            href={`/projects/${projectUuid}/proposals/${source.uuid}`}
                            className="mt-2 flex items-center justify-between rounded-lg bg-background p-3 hover:bg-[#F0EDE5] dark:hover:bg-[#26241f] transition-colors"
                          >
                            <div className="flex items-center gap-2">
                              <FileText className="h-3.5 w-3.5 text-primary" />
                              <span className="text-xs text-foreground">{source.title}</span>
                            </div>
                          </ChorusLink>
                        </div>
                      )}

                      {/* Dependencies Section */}
                      <div className="mt-5">
                        <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("tasks.dependencies")}
                        </label>

                        {depError && (
                          <div className="mt-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                            {depError}
                          </div>
                        )}

                        {isLoadingDeps ? (
                          <div className="mt-2 flex items-center justify-center py-4">
                            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                          </div>
                        ) : (
                          <>
                            {/* Depends On */}
                            {dependsOn.length > 0 && (
                              <div className="mt-2">
                                <div className="flex items-center gap-1.5 mb-1.5">
                                  <ArrowRight className="h-3 w-3 text-muted-foreground" />
                                  <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                    {t("tasks.dependsOn")}
                                  </span>
                                </div>
                                <div className="space-y-1.5">
                                  {dependsOn.map((dep, index) => isHiddenTaskLink(dep) ? (
                                    <HiddenTaskLine key={`hidden-${index}`} className="bg-background" />
                                  ) : (
                                    <div
                                      key={dep.uuid}
                                      className="group flex items-center justify-between rounded-lg bg-background p-3"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" />
                                        <span className="text-xs text-foreground truncate">
                                          {dep.title}
                                        </span>
                                        <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                                          {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                                        </Badge>
                                      </div>
                                      {canEdit && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                                        onClick={() => handleRemoveDependency(dep.uuid)}
                                      >
                                        <X className="h-3.5 w-3.5 text-muted-foreground hover:text-[#D32F2F]" />
                                      </Button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Depended By (blocked by this) */}
                            {dependedBy.length > 0 && (
                              <div className="mt-3">
                                <div className="flex items-center gap-1.5 mb-1.5">
                                  <ArrowRight className="h-3 w-3 rotate-180 text-muted-foreground" />
                                  <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                    {t("tasks.blockedByThis")}
                                  </span>
                                </div>
                                <div className="space-y-1.5">
                                  {dependedBy.map((dep, index) => isHiddenTaskLink(dep) ? (
                                    <HiddenTaskLine key={`hidden-${index}`} className="bg-background" />
                                  ) : (
                                    <div
                                      key={dep.uuid}
                                      className="group flex items-center justify-between rounded-lg bg-background p-3"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                        <span className="text-xs text-foreground truncate">
                                          {dep.title}
                                        </span>
                                        <Badge className={`shrink-0 text-[10px] ${statusColors[dep.status] || ""}`}>
                                          {t(`status.${statusI18nKeys[dep.status] || dep.status}`)}
                                        </Badge>
                                      </div>
                                      {canEdit && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0"
                                        onClick={() => handleRemoveDependedBy(dep.uuid)}
                                      >
                                        <X className="h-3.5 w-3.5 text-muted-foreground hover:text-[#D32F2F]" />
                                      </Button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {dependsOn.length === 0 && dependedBy.length === 0 && (
                              <p className="mt-2 text-sm italic text-muted-foreground">{t("tasks.noDependencies")}</p>
                            )}

                            {/* Add Dependency */}
                            {canEdit && availableDepsForAdd.length > 0 && (
                              <div className="mt-3">
                                <Select
                                  key={dependsOn.length}
                                  onValueChange={(uuid) => handleAddDependency(uuid)}
                                >
                                  <SelectTrigger className="h-8 border-border text-xs text-muted-foreground focus:ring-primary">
                                    <div className="flex items-center gap-1.5">
                                      <Plus className="h-3 w-3" />
                                      <SelectValue placeholder={t("tasks.addDependency")} />
                                    </div>
                                  </SelectTrigger>
                                  <SelectContent>
                                    {availableDepsForAdd.map((t) => (
                                      <SelectItem key={t.uuid} value={t.uuid}>
                                        <span className="truncate">{t.title}</span>
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                          </>
                        )}
                      </div>

                      {/* Structured Acceptance Criteria Section */}
                      {task && task.acceptanceCriteriaItems && task.acceptanceCriteriaItems.length > 0 && (() => {
                        const items = task.acceptanceCriteriaItems!;
                        const summary = task.acceptanceSummary;

                        const criterionStatusIcon = (status: string) => {
                          if (status === "passed") return <CircleCheck className="h-4 w-4 text-green-600 dark:text-[#6FD19A]" />;
                          if (status === "failed") return <CircleX className="h-4 w-4 text-red-600 dark:text-[#F08078]" />;
                          return <Timer className="h-4 w-4 text-yellow-600 dark:text-[#E0B44E]" />;
                        };

                        const criterionStatusColor = (status: string) => {
                          if (status === "passed") return "bg-green-50 text-green-700 dark:bg-[#14281a] dark:text-[#6FD19A]";
                          if (status === "failed") return "bg-red-50 text-red-700 dark:bg-[#331619] dark:text-[#F08078]";
                          return "bg-yellow-50 text-yellow-700 dark:bg-[#332a12] dark:text-[#E0B44E]";
                        };

                        const finishCriterionWrite = (result: { success: boolean; reason?: "statusChanged" }) => {
                          if (result.success || result.reason) router.refresh();
                          if (result.reason) {
                            toast.error(t(`tasks.${result.reason}`));
                            onStatusRefused?.();
                          }
                        };
                        const handleMarkCriterion = async (criterionUuid: string, newStatus: "passed" | "failed") => {
                          finishCriterionWrite(await markCriteriaAction(task.uuid, [{ uuid: criterionUuid, status: newStatus }], task.status));
                        };

                        return (
                          <div className="mt-5">
                            <div className="flex items-center justify-between">
                              <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                {t("acceptanceCriteria.title")}
                              </label>
                              {summary && (
                                <Badge className={criterionStatusColor(task.acceptanceStatus || "pending")} variant="secondary">
                                  {t("acceptanceCriteria.progress", { passed: summary.passed, total: summary.total })}
                                </Badge>
                              )}
                            </div>

                            <div className="mt-2 space-y-2">
                              {items.map((item) => (
                                <Card key={item.uuid} className="p-3">
                                  <div className="flex items-start gap-2">
                                    <div className="mt-0.5 shrink-0">
                                      {criterionStatusIcon(item.status)}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-xs text-foreground">{item.description}</span>
                                        <Badge variant="outline" className="text-[10px] shrink-0">
                                          {item.required ? t("acceptanceCriteria.required") : t("acceptanceCriteria.optional")}
                                        </Badge>
                                      </div>

                                      {/* Dual-track rows */}
                                      <div className="mt-2 space-y-1">
                                        <div className="flex items-center gap-2 text-[10px]">
                                          <span className="text-muted-foreground w-20 shrink-0">{t("acceptanceCriteria.devSelfCheck")}</span>
                                          <Badge className={`text-[10px] ${criterionStatusColor(item.devStatus)}`} variant="secondary">
                                            {criterionStatusIcon(item.devStatus)}
                                            <span className="ml-1">{t(`acceptanceCriteria.status.${item.devStatus}`)}</span>
                                          </Badge>
                                        </div>
                                        <div className="flex items-center gap-2 text-[10px]">
                                          <span className="text-muted-foreground w-20 shrink-0">{t("acceptanceCriteria.verification")}</span>
                                          <Badge className={`text-[10px] ${criterionStatusColor(item.status)}`} variant="secondary">
                                            {criterionStatusIcon(item.status)}
                                            <span className="ml-1">{t(`acceptanceCriteria.status.${item.status}`)}</span>
                                          </Badge>
                                        </div>
                                      </div>

                                      <CriterionEvidence
                                        label={t("acceptanceCriteria.devEvidence")}
                                        content={item.devEvidence}
                                        className="mt-2 rounded bg-background"
                                      />
                                      <CriterionEvidence
                                        label={t("acceptanceCriteria.verifyEvidence")}
                                        content={item.evidence}
                                        className="mt-2 rounded bg-background"
                                      />

                                      {/* Admin action buttons (hidden for Viewers) */}
                                      {!canEdit ? null : item.status === "pending" ? (
                                        <div className="mt-2 flex gap-2">
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-8 min-h-[44px] sm:min-h-0 flex-1 sm:flex-none text-xs text-green-700 dark:text-[#6FD19A] border-green-200 dark:border-[#2a4a34] hover:bg-green-50 dark:hover:bg-[#14281a]"
                                            onClick={() => handleMarkCriterion(item.uuid, "passed")}
                                          >
                                            <CircleCheck className="h-3.5 w-3.5 mr-1" />
                                            {t("acceptanceCriteria.pass")}
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-8 min-h-[44px] sm:min-h-0 flex-1 sm:flex-none text-xs text-red-700 dark:text-[#F08078] border-red-200 dark:border-[#5a2a2e] hover:bg-red-50 dark:hover:bg-[#331619]"
                                            onClick={() => handleMarkCriterion(item.uuid, "failed")}
                                          >
                                            <CircleX className="h-3.5 w-3.5 mr-1" />
                                            {t("acceptanceCriteria.fail")}
                                          </Button>
                                        </div>
                                      ) : (
                                        <div className="mt-2">
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 min-h-[44px] sm:min-h-0 text-xs text-muted-foreground hover:text-foreground"
                                            onClick={async () => finishCriterionWrite(await resetCriterionAction(task.uuid, item.uuid, task.status))}
                                          >
                                            {t("acceptanceCriteria.undoVerification")}
                                          </Button>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </Card>
                              ))}

                              {/* Gate warning */}
                              {summary && (summary.requiredPending > 0 || summary.requiredFailed > 0) && (
                                <div className="flex items-center gap-2 rounded-lg bg-yellow-50 dark:bg-[#332a12] p-3 mt-2">
                                  <AlertTriangle className="h-4 w-4 text-yellow-600 dark:text-[#E0B44E] shrink-0" />
                                  <span className="text-xs text-yellow-700 dark:text-[#E0B44E]">
                                    {t("acceptanceCriteria.gateBlocked", { count: summary.requiredPending + summary.requiredFailed })}
                                  </span>
                                </div>
                              )}
                              {summary && summary.requiredPending === 0 && summary.requiredFailed === 0 && summary.required > 0 && (
                                <div className="flex items-center gap-2 rounded-lg bg-green-50 dark:bg-[#14281a] p-3 mt-2">
                                  <CircleCheck className="h-4 w-4 text-green-600 dark:text-[#6FD19A] shrink-0" />
                                  <span className="text-xs text-green-700 dark:text-[#6FD19A]">
                                    {t("acceptanceCriteria.gateReady")}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })()}

                      {/* References Section - external evidence */}
                      <div className="mt-5">
                        <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("references.title")}
                        </label>
                        <div className="mt-2">
                          <ReferencesSection
                            targetType="task"
                            targetUuid={task.uuid}
                            canWrite
                            compact
                          />
                        </div>
                      </div>

                      <div className="mt-5">
                        <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("branches.title")}
                        </label>
                        <div className="mt-2">
                          <BranchesSection targetType="task" targetUuid={task.uuid} />
                        </div>
                      </div>
                    </motion.div>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>
            <TabsContent value="activity" forceMount className="flex min-h-0 flex-col data-[state=inactive]:hidden">
              <ScrollArea className="flex-1 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block">
                <div className="px-6 py-5">
                  {/* Comments Section */}
                  <div>
                    <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {t("comments.title")}
                    </label>
                    <div className="mt-3">
                      <UnifiedComments
                        key={task.uuid}
                        targetType="task"
                        targetUuid={task.uuid}
                        currentUserUuid={currentUserUuid}
                        onCountChange={setCommentCount}
                        compact
                      />
                    </div>
                  </div>

                  {/* Activity Section */}
                  <div className="mt-5">
                    <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {t("common.activity")}
                    </label>
                    <div className="mt-2 space-y-3">
                      {isLoadingActivities ? (
                        <div className="flex items-center justify-center py-4">
                          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                        </div>
                      ) : activities.length === 0 ? (
                        <p className="text-sm text-muted-foreground italic">{t("common.noActivity")}</p>
                      ) : (
                        activities.map((activity) => (
                          <div key={activity.uuid} className="flex items-start gap-2.5">
                            <div className="flex h-5 w-5 items-center justify-center rounded-full bg-secondary">
                              <div className={`h-2 w-2 rounded-full ${getActivityDotColor(activity.action)}`} />
                            </div>
                            <div className="flex-1">
                              <p className="text-xs text-foreground">
                                {formatActivityMessage(activity, t)}
                              </p>
                              {activityDetails(activity, t).map((line, index) => (
                                <p key={index} className="mt-0.5 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                                  {line}
                                </p>
                              ))}
                              <p className="text-[10px] text-muted-foreground">{formatRelativeTime(activity.createdAt, t)}</p>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        ) : (
          <ScrollArea className="flex-1 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block">
            <div className="px-6 py-5">{isEditing ? renderEditForm() : null}</div>
          </ScrollArea>
        )}

        {/* Panel Footer */}
        <div className="border-t border-secondary px-6 py-4">
          <div className="flex items-center gap-3">
            {isEditing ? (
              <>
                <Button
                  variant="outline"
                  className="border-border"
                  onClick={handleCancelEdit}
                  disabled={isSaving}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  className="bg-primary hover:bg-[#B56A42] text-white"
                  onClick={handleSaveEdit}
                  disabled={isSaving || !editTitle.trim()}
                >
                  {isSaving ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t("common.saving")}
                    </>
                  ) : (
                    <>
                      <Check className="mr-2 h-4 w-4" />
                      {isCreateMode ? t("common.create") : t("tasks.saveChanges")}
                    </>
                  )}
                </Button>
              </>
            ) : task && canEdit ? (
              <>
                {task.status !== "done" && task.status !== "closed" && (
                  <UseSwarmButton
                    targetType="task"
                    targetUuid={task.uuid}
                    title={task.title}
                    refreshKey={`${task.status}:${task.assignee?.type ?? ""}:${task.assignee?.uuid ?? ""}`}
                    className="border-border"
                  />
                )}
                {canStart && (
                  <Button
                    className="flex-1 bg-[#1976D2] hover:bg-[#1565C0] text-white"
                    onClick={() => handleStatusChange("in_progress")}
                    disabled={isLoading}
                  >
                    <Play className="mr-2 h-4 w-4" />
                    {t("tasks.startWork")}
                  </Button>
                )}
                {canMarkToVerify && (
                  <OpenRoundSubmitTooltip
                    roundNumber={openRound ?? null}
                    className="flex-1"
                  >
                    <Button
                      className="flex-1 bg-[#7B1FA2] hover:bg-[#6A1B9A] text-white"
                      onClick={() => handleStatusChange("to_verify")}
                      disabled={isLoading || openRound !== null}
                    >
                      <Eye className="mr-2 h-4 w-4" />
                      {t("tasks.submitForReview")}
                    </Button>
                  </OpenRoundSubmitTooltip>
                )}
                {canMarkDone && (
                  <Button
                    className="flex-1 bg-[#22C55E] hover:bg-[#16A34A] text-white"
                    onClick={() => setVerifyDialogOpen(true)}
                    disabled={isLoading}
                    data-testid="task-mark-verified"
                  >
                    <CheckCircle className="mr-2 h-4 w-4" />
                    {t("tasks.markAsVerified")}
                  </Button>
                )}
                {canMarkDone && (
                  <VerifyTaskDialog
                    open={verifyDialogOpen}
                    onOpenChange={setVerifyDialogOpen}
                    taskUuid={task.uuid}
                    taskTitle={task.title}
                    scope={task.acceptanceCriteriaItems ? toAcceptanceScope(task.acceptanceCriteriaItems) : null}
                    // Same AC-gated server path as the Pending inline verify; a refused
                    // gate surfaces in the dialog.
                    onConfirm={async () => {
                      const result = await verifyTaskAction(task.uuid, task.status);
                      if (!result.success && result.reason === "statusChanged") {
                        toast.error(t("tasks.statusChanged"));
                        setVerifyDialogOpen(false);
                        refreshAfterStatusRefusal();
                      }
                      return result;
                    }}
                    onSuccess={() => {
                      refreshPending();
                      closeAfterSave();
                      router.refresh();
                    }}
                  />
                )}
                {(task.status === "done" || task.status === "closed") && (
                  <div className="flex-1 text-sm text-muted-foreground text-center">
                    {t("tasks.taskCompleted")}
                  </div>
                )}
                {canReopen && (
                  <Button
                    variant="outline"
                    className="border-border"
                    onClick={handleReopen}
                    disabled={isLoading}
                  >
                    <RotateCcw className="mr-2 h-4 w-4" />
                    {t("tasks.reopen")}
                  </Button>
                )}
                <div className="ml-auto">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9 border-border text-[#D32F2F] dark:text-[#F08078] hover:bg-[#FFEBEE] dark:hover:bg-[#331619] hover:text-[#D32F2F] hover:border-[#D32F2F]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t("tasks.deleteTask")}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {t("tasks.deleteTaskConfirm", { title: task.title })}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          onClick={handleDelete}
                          disabled={isDeleting}
                        >
                          {isDeleting ? (
                            <>
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                              {t("common.delete")}
                            </>
                          ) : (
                            t("common.delete")
                          )}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <DependencyBlockedDialog
        blocked={blockedStart?.taskUuid === task?.uuid ? blockedStart : null}
        onClose={() => setBlockedStart(null)}
        onStatusChanged={refreshAfterStatusRefusal}
        onForced={() => {
          closeAfterSave();
          router.refresh();
        }}
      />

      {/* Assign Task Modal */}
      {task && showAssignModal && (
        <AssignTaskModal
          task={task}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          onClose={() => setShowAssignModal(false)}
        />
      )}
    </>
  );
}
