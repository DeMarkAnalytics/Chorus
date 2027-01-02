"use client";

// The list of the global Pending page: filters, and one row per item with the actions the viewer may perform.
// Approve, reject, verify and reopen ask in a dialog first; the actions on a stopped agent run at once.

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Bot, GitPullRequest, User, Inbox, Clock, ExternalLink, Check, X, RotateCcw, MessageSquareMore, MonitorPlay, Loader2, Network } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NoteDialogContent } from "@/components/ui/note-dialog";
import { useDesignCheck } from "@/hooks/use-design-check";
import { DesignCheckBlock, DesignCheckConfirm, designCheckIsWide } from "@/components/design-links/design-check-block";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { PullRequestLabelBadge } from "@/components/branches/record-parts";
import { ApprovalScope, AcceptanceScope } from "@/components/approval-scope";
import { SummaryWithReviewNotice } from "@/components/review-notice";
import { VerifyTaskDialog } from "@/components/verify-task-dialog";
import { useReviewNotice } from "@/hooks/use-review-notice";
import { ApprovalAnswerDialog, ApprovalRequestCard, WRAP_ANYWHERE } from "@/components/approval-request-card";
import { AgentErrorText, StopActions, WakeNotices, useResetTime, type StopActionKind } from "./pending-stop-parts";
import { BlockerList } from "@/app/(dashboard)/projects/[uuid]/tasks/blocker-list";
import type { TaskBlocker } from "@/services/task.service";
import { cn } from "@/lib/utils";
import type { ApprovalScopeData, AcceptanceScopeData } from "@/lib/approval-scope";
import { elapsedBucket } from "@/lib/pending-time";
import { withTaskTab } from "@/lib/task-panel-tab";
import { authFetch } from "@/lib/auth-client";
import { usePendingCount } from "@/contexts/pending-count-context";
import { useAgentPresenceOptional } from "@/contexts/agent-presence-context";
import { useReplyOrder } from "@/hooks/use-reply-order";
import type { PendingItem, PendingItemType, PendingActionKind } from "@/services/pending-actions.service";
import type { ApprovalOption } from "@/types/approval-request";
import {
  approveProposalFromPending,
  rejectProposalFromPending,
  verifyTaskFromPending,
  reopenTaskFromPending,
  getProposalScopeAction,
  getTaskAcceptanceScopeAction,
  wakeFromPending,
  cancelWakeFromPending,
  dismissFromPending,
  undoDismissFromPending,
  confirmSwarmPlanFromPending,
  cancelSwarmPlanFromPending,
  type PendingActionResult,
  type StopRefusalCode,
} from "./actions";
import { fetchSwarmEligibility, fetchSwarmRun, newIdempotencyKey, swarmErrorText } from "@/components/swarm/swarm-client";
import { useSwarmModalOptional } from "@/components/swarm/swarm-modal-context";
import { PlanSummary, planSummaryFromRun } from "@/components/swarm/plan-summary";
import { SWARM_CONFIRM_BUTTON } from "@/components/swarm/swarm-status";
import type { SwarmRunDetailDTO, SwarmTargetType } from "@/services/swarm-run.types";

export type PendingTab = "all" | "approvals" | "elaboration" | "execution";

// Mirrors PENDING_TYPE_GROUPS in the service (value import would pull prisma
// into the client bundle).
const TAB_TYPES: Record<Exclude<PendingTab, "all">, PendingItemType[]> = {
  approvals: ["proposal_pending", "task_to_verify", "approval_requested", "pull_request_ready", "swarm_plan_pending"],
  elaboration: ["elaboration_pending", "questions_pending"],
  execution: ["exec_interrupted", "exec_failed_turn", "agent_offline"],
};
const TABS: PendingTab[] = ["all", "approvals", "elaboration", "execution"];
const ALL_PROJECTS = "__all__";
/** Why the server did nothing for a stop action. A changed item has its own message and a reload. */
const REFUSAL_TEXT: Record<Exclude<StopRefusalCode, "stale">, string> = {
  unauthorized: "pending.refusal.unauthorized",
  forbidden: "pending.refusal.forbidden",
  unsupported: "pending.refusal.unsupported",
  unavailable: "pending.refusal.unavailable",
};
/** A message with "Undo" stays long enough to reach its button with the keyboard. */
const UNDO_TOAST_MS = 8000;

// Status pills: light hue + dark: pair (CLAUDE.md dark-theme rules).
const TYPE_BADGE_CLASS: Record<PendingItemType, string> = {
  proposal_pending: "bg-[#E3F2FD] text-[#1565C0] dark:bg-[#132536] dark:text-[#7DB8F0]",
  task_to_verify: "bg-[#F3E5F5] text-[#7B1FA2] dark:bg-[#2A1830] dark:text-[#CE93D8]",
  elaboration_pending: "bg-[#FFF3E0] text-[#B26A00] dark:bg-[#33240f] dark:text-[#F0B860]",
  questions_pending: "bg-[#FFF3E0] text-[#B26A00] dark:bg-[#33240f] dark:text-[#F0B860]",
  approval_requested: "bg-[#E8F5E9] text-[#2E7D32] dark:bg-[#14281a] dark:text-[#6FD19A]",
  pull_request_ready: "bg-secondary text-foreground",
  exec_interrupted: "bg-[#FFEBEE] text-[#C62828] dark:bg-[#331619] dark:text-[#F08078]",
  exec_failed_turn: "bg-[#FFEBEE] text-[#C62828] dark:bg-[#331619] dark:text-[#F08078]",
  agent_offline: "bg-[#ECEFF1] text-[#546E7A] dark:bg-[#22282b] dark:text-[#A7B6BE]",
  swarm_plan_pending: "bg-[#F1ECFA] text-[#6A4FB6] dark:bg-[#2A2040] dark:text-[#B39DDB]",
};

// Defaults for params that an item can lack, so the message always resolves.
const REASON_DEFAULTS: Record<string, Record<string, string | number>> = {
  "pending.reason.execFailedTurn": { agentName: "" },
  "pending.reason.execInterrupted": { interruptedReason: "unknown", agentName: "" },
};

type DialogKind = "approve_proposal" | "reject_proposal" | "verify_task" | "reopen_task" | "confirm_swarm_plan" | "cancel_swarm_plan";
type SwarmDialogKind = "confirm_swarm_plan" | "cancel_swarm_plan";
// verify_task uses the shared VerifyTaskDialog, swarm plans use SwarmPlanPendingDialog;
// the rest use PendingActionDialog.
type NoteDialogKind = Exclude<DialogKind, "verify_task" | SwarmDialogKind>;
const DIALOG_KINDS = new Set<PendingActionKind>(["approve_proposal", "reject_proposal", "verify_task", "reopen_task", "confirm_swarm_plan", "cancel_swarm_plan"]);
const isSwarmKind = (kind: DialogKind): kind is SwarmDialogKind => kind === "confirm_swarm_plan" || kind === "cancel_swarm_plan";

export function filterPendingItems(items: PendingItem[], projectUuid: string | null, tab: PendingTab): PendingItem[] {
  return items.filter(
    (i) => (!projectUuid || i.projectUuid === projectUuid) && (tab === "all" || TAB_TYPES[tab].includes(i.type)),
  );
}

function entityHref(item: PendingItem): string {
  // Elaboration items deep-link into the idea panel's Elaboration tab.
  if (item.type === "elaboration_pending") return `${item.entity.href}?tab=elaboration`;
  // The link names the tab the request is on, as the notification about it does.
  if (item.type === "approval_requested" && item.entity.type === "task") return withTaskTab(item.entity.href, item.type);
  return item.entity.href;
}

interface PendingListProps {
  initialItems: PendingItem[];
  initialProjectUuid?: string | null;
}

export function PendingList({ initialItems, initialProjectUuid = null }: PendingListProps) {
  const t = useTranslations();
  const { generation, refresh: refreshCount } = usePendingCount();
  const [items, setItems] = useState<PendingItem[]>(initialItems);
  const [projectUuid, setProjectUuid] = useState<string | null>(initialProjectUuid);
  // A same-route navigation (e.g. clicking a digest notification while already on
  // /pending) re-renders with a new ?project= but keeps this client component
  // mounted, so adopt the new initial project when the prop changes.
  const [seenInitialProject, setSeenInitialProject] = useState(initialProjectUuid);
  if (initialProjectUuid !== seenInitialProject) {
    setSeenInitialProject(initialProjectUuid);
    setProjectUuid(initialProjectUuid);
  }
  const [tab, setTab] = useState<PendingTab>("all");
  const [dialog, setDialog] = useState<{ item: PendingItem; kind: DialogKind } | null>(null);
  // The approval request answer being confirmed. It holds its own copy of the row, so the
  // confirmation stays open, and can say who closed the request, after a reload has dropped the row.
  const [answering, setAnswering] = useState<{ item: PendingItem; option: ApprovalOption } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // An older reply can still hold a row acted on since. There is one list, so one key.
  const order = useReplyOrder("pending");
  // The newest list a reload has shown, and how many were shown.
  const shownList = useRef({ count: 0, items: initialItems });
  // The lists that came by themselves: an event asked for them, and no action on a stopped agent was running when they came.
  const eventLists = useRef(new WeakSet<PendingItem[]>());
  const runningStopActions = useRef(0);
  /**
   * Resolves to the list it has shown. "outdated": a newer list is shown already, or is on its
   * way after another action. "failed": no list came.
   */
  const fetchList = useCallback(async (byEvent: boolean): Promise<PendingItem[] | "outdated" | "failed"> => {
    const mine = order.start();
    try {
      const res = await authFetch("/api/pending");
      if (!res.ok) return "failed";
      const data = await res.json();
      if (data?.success && Array.isArray(data.data?.items)) {
        if (!order.accept(mine)) return "outdated";
        if (byEvent && runningStopActions.current === 0) eventLists.current.add(data.data.items);
        shownList.current = { count: shownList.current.count + 1, items: data.data.items };
        setItems(data.data.items);
        setNow(Date.now());
        return data.data.items;
      }
    } catch {
      // Keep the current list; the next notification event retries.
    }
    return "failed";
  }, [order]);
  // The newest reload, for an action that waits until no newer list is on its way.
  const lastReload = useRef<ReturnType<typeof fetchList> | null>(null);
  const reload = useCallback((byEvent = false) => (lastReload.current = fetchList(byEvent)), [fetchList]);

  // Read the list again whenever the shell asks for it (`generation` rises): on a live event, when the
  // browser tab is shown again, and after a save elsewhere that settles an item. Not on the first
  // render: the effect below reads the list then.
  const firstGeneration = useRef(generation);
  useEffect(() => {
    if (generation === firstGeneration.current) return;
    void reload(true);
  }, [generation, reload]);

  // A list from the server can be a copy the browser kept (Back, Forward), or one made while a save
  // elsewhere was still running. It also has no order among the replies of reloads, so it is never
  // shown in place of the current list. Each one, the first included, asks for the list and the badge number again.
  useEffect(() => {
    void reload(true);
    refreshCount();
  }, [initialItems, reload, refreshCount]);

  // Keep waiting durations fresh.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const projects = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of items) map.set(i.projectUuid, i.projectName);
    if (projectUuid && !map.has(projectUuid)) map.set(projectUuid, t("pending.filter.unknownProject"));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [items, projectUuid, t]);

  const projectItems = useMemo(() => filterPendingItems(items, projectUuid, "all"), [items, projectUuid]);
  const visible = useMemo(() => filterPendingItems(projectItems, null, tab), [projectItems, tab]);
  const tabCount = (value: PendingTab) => filterPendingItems(projectItems, null, value).length;

  const onDone = useCallback(() => {
    setDialog(null);
    setAnswering(null);
    void reload();
    refreshCount();
  }, [reload, refreshCount]);

  // ===== Stopped agents: wake, cancel wake, dismiss =====

  const resetTime = useResetTime();
  const listRef = useRef<HTMLDivElement>(null);
  // What a screen reader hears when a row changes in place, as no message is shown then.
  const [announcement, setAnnouncement] = useState("");
  const shownRows = () => [...(listRef.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [])];
  /** The rows that can take the focus of the row at `at`: those after it, then those before it, nearest first. */
  const around = (rows: HTMLElement[], at: number) => [...rows.slice(at + 1), ...rows.slice(0, at).reverse()].map((el) => el.dataset.key ?? "");
  // The row `from` had the keyboard focus at an action. When it leaves, the first row of `to` that is shown takes it.
  const focusNext = useRef<{ from: string; to: string[] } | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    const rows = shownRows();
    const at = rows.findIndex((el) => el.dataset.key === next.from);
    if (at >= 0) {
      // Still shown: it keeps its turn while the focus is in it, with the rows that are around it now.
      focusNext.current = rows[at].contains(document.activeElement) ? { from: next.from, to: around(rows, at) } : null;
      return;
    }
    focusNext.current = null;
    // A focus that was moved to another element in the meantime stays there.
    if (document.activeElement && document.activeElement !== document.body) return;
    const shown = new Map(rows.map((el) => [el.dataset.key, el]));
    const row = next.to.map((key) => shown.get(key)).find(Boolean);
    const target = row?.querySelector<HTMLElement>("a[href], button:not([disabled])")
      ?? listRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    // After the reader's own action the row is brought into view. A list that came by itself must not move the page.
    target?.focus({ preventScroll: eventLists.current.has(items) });
  });
  /** Call while the row is still shown, before a change that can take it out. */
  const passFocusOn = (item: PendingItem) => {
    const rows = shownRows();
    const at = rows.findIndex((el) => el.dataset.key === item.key);
    // Without the focus in this row, the row another action recorded keeps its turn.
    if (at < 0 || !rows[at].contains(document.activeElement)) return;
    focusNext.current = { from: item.key, to: around(rows, at) };
  };

  /** Takes a row out at once. A reload that started earlier still holds it, so it no longer counts. */
  const leave = (item: PendingItem) => {
    passFocusOn(item);
    order.outdateRunning();
    setItems((prev) => prev.filter((i) => i.key !== item.key));
  };
  /** Shows a row as the server will list it next, until the reload brings that list. */
  const showAs = (next: PendingItem, index?: number) => {
    order.outdateRunning();
    setItems((prev) => {
      if (prev.some((i) => i.key === next.key)) return prev.map((i) => (i.key === next.key ? next : i));
      const at = Math.min(index ?? prev.length, prev.length);
      return [...prev.slice(0, at), next, ...prev.slice(at)];
    });
  };
  const settle = () => {
    void reload();
    refreshCount();
  };
  /** Reloads when the list decides whether the row stays: true when the list on the screen has it, "failed" when none came. */
  const reloadFor = async (item: PendingItem): Promise<boolean | "failed"> => {
    passFocusOn(item);
    const before = shownList.current.count;
    let asked = reload();
    refreshCount();
    let list = await asked;
    // Another action can outdate this reload. Its own reload is newer, so that one is waited for too.
    while (list === "outdated" && lastReload.current && lastReload.current !== asked) {
      asked = lastReload.current;
      list = await asked;
    }
    // A list that came since the action knows it, also when the newest reload failed after it.
    return shownList.current.count > before ? shownList.current.items.some((i) => i.key === item.key) : "failed";
  };
  /** `row` is the row of the refused action, when it is in the list. */
  const refuse = async ({ code }: { code: StopRefusalCode }, row?: PendingItem) => {
    if (code !== "stale") {
      toast.error(t(REFUSAL_TEXT[code] ?? "pending.actionFailed"));
      return;
    }
    toast.warning(t("pending.stale"));
    if (row) await reloadFor(row);
    else settle();
  };
  /** "Undo" brings the row back where it was, without a message. A screen reader hears it. */
  const undo = async (item: PendingItem, index: number, action: typeof undoDismissFromPending) => {
    try {
      const result = await action(item.key, item.version);
      if (!result.success) return refuse(result);
      showAs(item, index);
      setAnnouncement(t("pending.announce.restored"));
      settle();
    } catch {
      toast.error(t("pending.actionFailed"));
    }
  };

  const actOnStop = async (item: PendingItem, kind: StopActionKind): Promise<void> => {
    const agentName = item.actor?.name || t("pending.theAgent");
    const index = items.findIndex((i) => i.key === item.key);
    const without = (action: PendingActionKind) => item.actions.filter((a) => a !== action);
    setAnnouncement("");
    try {
      if (kind === "dismiss") {
        const result = await dismissFromPending(item.key, item.version);
        if (!result.success) return refuse(result, item);
        leave(item);
        toast.success(t("pending.toast.dismissed"), {
          description: t(item.type === "pull_request_ready" ? "pending.toast.notNowBody" : item.wake?.state === "waiting" ? "pending.toast.dismissedWakeStopped" : "pending.toast.dismissedBody"),
          duration: UNDO_TOAST_MS,
          action: { label: t("pending.toast.undo"), onClick: () => void undo(item, index, undoDismissFromPending) },
        });
        return settle();
      }

      if (kind === "cancel_wake") {
        const result = await cancelWakeFromPending(item.key, item.version);
        if (!result.success) return refuse(result, item);
        showAs({ ...item, wake: item.wake && { ...item.wake, state: null, wakeAt: null }, actions: ["wake", ...without("cancel_wake")] });
        setAnnouncement(t("pending.announce.wakeCancelled"));
        return settle();
      }

      const result = await wakeFromPending(item.key, item.version);
      if (!result.success) return refuse(result, item);
      const { state, limitResetsAt, error } = result.wake;
      if (state === "failed") {
        // The row stays, with the reason.
        showAs({ ...item, wake: item.wake && { ...item.wake, state: "failed", error } });
        setAnnouncement([t("pending.wakeNotice.failedTitle"), error ? t(error) : ""].filter(Boolean).join(" "));
        return settle();
      }
      if (state === "cancelled") {
        // The stop was over when the wake was to be sent, so nothing was sent.
        leave(item);
        toast.warning(t("pending.stale"));
        return settle();
      }
      if (state === "waiting" && limitResetsAt) {
        // Kept until the reset that the server just read. The row is hidden until then.
        leave(item);
        toast.success(t("pending.toast.wakeAtReset", { agentName }), {
          description: t("pending.toast.wakeAtResetBody", { time: resetTime(limitResetsAt) }),
          duration: UNDO_TOAST_MS,
          action: { label: t("pending.toast.undo"), onClick: () => void undo(item, index, cancelWakeFromPending) },
        });
        return settle();
      }
      if (state === "waiting") {
        // Kept until the agent can take it. The list says whether the row stays: it does for an offline agent.
        const waitingRow: PendingItem = { ...item, wake: item.wake && { ...item.wake, state: "waiting", error: null }, actions: ["cancel_wake", ...without("wake")] };
        order.outdateRunning();
        let listed = await reloadFor(item);
        if (listed === "failed") listed = await reloadFor(item);
        // No list came, also not when asked again: show the row as kept. A reload still on its way knows the wake.
        if (listed === "failed") setItems((prev) => prev.map((i) => (i.key === item.key ? waitingRow : i)));
        if (listed) {
          setAnnouncement(`${t("pending.wakeNotice.waitingTitle")} ${t("pending.wakeNotice.waitingBody", { agentName })}`);
          return;
        }
      } else {
        leave(item);
        settle();
      }
      toast.success(t("pending.toast.wakeSent", { agentName }), { description: t("pending.toast.wakeSentBody") });
    } catch {
      toast.error(t("pending.actionFailed"));
    }
  };
  /** A list that comes while the action runs, its reloads included, is not one that came by itself. */
  const runStopAction = async (item: PendingItem, kind: StopActionKind): Promise<void> => {
    runningStopActions.current += 1;
    try {
      await actOnStop(item, kind);
    } finally {
      runningStopActions.current -= 1;
    }
  };

  return (
    <div className="flex flex-col gap-4" ref={listRef}>
      <p className="sr-only" role="status" data-testid="pending-announcement">
        {announcement}
      </p>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <Tabs value={tab} onValueChange={(v) => setTab(v as PendingTab)} className="min-w-0">
          {/* On a narrow screen the four tabs don't fit in one row, so they wrap. */}
          <TabsList className="h-auto min-h-9 max-w-full flex-wrap justify-start">
            {TABS.map((value) => (
              <TabsTrigger key={value} value={value} data-testid={`pending-tab-${value}`}>
                {t(`pending.tabs.${value}`)}
                <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">{tabCount(value)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Select
          value={projectUuid ?? ALL_PROJECTS}
          onValueChange={(v) => setProjectUuid(v === ALL_PROJECTS ? null : v)}
        >
          <SelectTrigger className="w-full md:w-[240px] md:shrink-0" aria-label={t("pending.filter.project")}>
            <SelectValue placeholder={t("pending.filter.allProjects")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROJECTS}>{t("pending.filter.allProjects")}</SelectItem>
            {projects.map(([uuid, name]) => (
              <SelectItem key={uuid} value={uuid}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {visible.length === 0 ? (
        <Card data-testid="pending-empty">
          <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
            <Inbox className="h-8 w-8 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">{t("pending.empty.title")}</p>
            <p className="text-xs text-muted-foreground">
              {items.length === 0 ? t("pending.empty.description") : t("pending.empty.filtered")}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {visible.map((item) =>
            item.type === "approval_requested" && item.request ? (
              <ApprovalRequestRow
                key={item.key}
                item={item}
                request={item.request}
                now={now}
                onChoose={(option) => setAnswering({ item, option })}
              />
            ) : (
              <PendingRow
                key={item.key}
                item={item}
                now={now}
                onAction={(kind) => setDialog({ item, kind })}
                onStop={(kind) => runStopAction(item, kind)}
              />
            ),
          )}
        </div>
      )}

      {dialog?.kind === "verify_task" && (
        <VerifyTaskDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          taskUuid={dialog.item.entity.uuid}
          taskTitle={dialog.item.entity.title}
          onConfirm={() => verifyTaskFromPending(dialog.item.entity.uuid, dialog.item.version)}
          onSuccess={() => {
            toast.success(t("pending.toast.verify_task"));
            onDone();
          }}
          onStale={() => {
            toast.warning(t("pending.stale"));
            onDone();
          }}
        />
      )}
      {dialog && isSwarmKind(dialog.kind) && (
        <SwarmPlanPendingDialog
          item={dialog.item}
          kind={dialog.kind}
          onOpenChange={(open) => !open && setDialog(null)}
          onDone={onDone}
        />
      )}
      {dialog && dialog.kind !== "verify_task" && !isSwarmKind(dialog.kind) && (
        <PendingActionDialog
          item={dialog.item}
          kind={dialog.kind as NoteDialogKind}
          onOpenChange={(open) => !open && setDialog(null)}
          onDone={onDone}
          onStale={onDone}
        />
      )}
      {answering?.item.request && (
        <ApprovalAnswerDialog
          request={answering.item.request}
          option={answering.option}
          askerName={answering.item.actor?.name || null}
          onCancel={() => setAnswering(null)}
          onAnswered={() => {
            // The answered request leaves the list at once; the reload and the badge follow.
            // A reload that started before the answer still holds the row, so it no longer counts.
            order.outdateRunning();
            setItems((prev) => prev.filter((i) => i.key !== answering.item.key));
            onDone();
          }}
          onStale={onDone}
        />
      )}
    </div>
  );
}

// ===== Row =====

function PendingRow({
  item,
  now,
  onAction,
  onStop,
}: {
  item: PendingItem;
  now: number;
  onAction: (kind: DialogKind) => void;
  /** Resolves when the action is over, whatever its result. */
  onStop: (kind: StopActionKind) => Promise<void>;
}) {
  const t = useTranslations();
  const presence = useAgentPresenceOptional();
  const swarmModal = useSwarmModalOptional();
  const reasonParams = { ...(REASON_DEFAULTS[item.reason] ?? {}), ...(item.reasonParams ?? {}) };
  const ActorIcon = item.actor?.type === "agent" ? Bot : User;
  const chips = impactChips(item, t);
  const isStop = TAB_TYPES.execution.includes(item.type);
  // While one button of a stop works, the others are off.
  const [busy, setBusy] = useState<StopActionKind | null>(null);
  const runStop = (kind: StopActionKind) => {
    setBusy(kind);
    void onStop(kind).finally(() => setBusy(null));
  };

  const links = item.actions.map((action) => {
    if (action === "open_session") {
      const agentUuid = item.actor?.type === "agent" ? item.actor.uuid : null;
      if (!presence || !agentUuid) return null;
      return (
        <Button
          key={action}
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={!!busy}
          onClick={() => presence.openChatForAgent(agentUuid)}
        >
          <MonitorPlay className="h-4 w-4" />
          {t("pending.actions.openSession")}
        </Button>
      );
    }
    if (action === "open" && item.pullRequest?.url) {
      return (
        <Button key={action} asChild size="sm" variant="outline" className="gap-1.5 max-sm:h-11">
          <a href={item.pullRequest.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-4 w-4" />
            {t("pending.actions.openPullRequest")}
          </a>
        </Button>
      );
    }
    if (action === "dismiss" && item.pullRequest) {
      return (
        <Button key={action} size="sm" variant="ghost" className="text-muted-foreground max-sm:h-11" disabled={!!busy} onClick={() => runStop("dismiss")} data-testid="pending-action-not-now">
          {t("pending.actions.notNow")}
        </Button>
      );
    }
    if (action === "open") {
      return busy ? (
        <Button key={action} size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" disabled>
          {t("pending.actions.open")}
        </Button>
      ) : (
        <Button key={action} asChild size="sm" variant="ghost" className="gap-1.5 text-muted-foreground">
          <Link href={entityHref(item)}>{t("pending.actions.open")}</Link>
        </Button>
      );
    }
    return null;
  });

  return (
    <Card data-testid="pending-item" data-type={item.type} data-key={item.key} className="@container gap-0 py-0">
      <CardContent className="flex flex-col gap-2.5 p-4">
        <PendingRowHeader item={item} now={now} />

        <Link href={entityHref(item)} className="text-sm font-medium text-foreground hover:text-primary hover:underline">
          {item.entity.title || t("pending.untitled")}
        </Link>

        <p className="text-sm text-muted-foreground">{t(item.reason, reasonParams)}</p>
        {item.reasonParams?.errorText && <AgentErrorText text={String(item.reasonParams.errorText)} />}

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {item.actor && (
            <span className="flex items-center gap-1">
              <ActorIcon className="h-3.5 w-3.5" />
              {t("pending.actor", { name: item.actor.name || t("pending.unknownActor") })}
            </span>
          )}
          {chips.map((chip) => (
            <Badge key={chip} variant="secondary" className="text-[11px]">
              {chip}
            </Badge>
          ))}
        </div>

        {item.evidence.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="text-muted-foreground">{t("pending.evidenceLabel")}</span>
            {item.evidence.map((ev, i) => (
              <Link
                key={`${ev.label}-${i}`}
                href={ev.href}
                className="flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                {t(ev.label)}
              </Link>
            ))}
          </div>
        )}

        {isStop && <WakeNotices item={item} agentName={item.actor?.name || t("pending.theAgent")} />}

        {isStop ? (
          <StopActions item={item} busy={busy} onStop={runStop}>
            {links}
          </StopActions>
        ) : (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {item.actions.map((action) => {
              if (DIALOG_KINDS.has(action)) {
                return <ActionButton key={action} action={action as DialogKind} onClick={() => onAction(action as DialogKind)} />;
              }
              if (action === "answer_elaboration") {
                return (
                  <Button key={action} asChild size="sm" className="gap-1.5">
                    <Link href={`${item.entity.href}?tab=elaboration`}>
                      <MessageSquareMore className="h-4 w-4" />
                      {t("pending.actions.answerElaboration")}
                    </Link>
                  </Button>
                );
              }
              return null;
            })}
            {links}
            {item.swarmRun && swarmModal && (
              <Button
                size="sm"
                variant="ghost"
                className="gap-1.5 text-muted-foreground"
                onClick={() => swarmModal.openSwarmRun(item.swarmRun!.uuid)}
                data-testid="pending-open-swarm"
              >
                <Network className="h-4 w-4" />
                {t("pending.actions.openSwarm")}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The top line of every row: what it is, its project and how long it has waited. */
function PendingRowHeader({ item, now }: { item: PendingItem; now: number }) {
  const t = useTranslations();
  const waiting = elapsedBucket(item.waitingSince, now);
  const isPullRequest = item.type === "pull_request_ready";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Badge className={TYPE_BADGE_CLASS[item.type]}>{isPullRequest && <GitPullRequest aria-hidden="true" />}{t(`pending.type.${item.type}`)}</Badge>
      {isPullRequest && <PullRequestLabelBadge label="ready" />}
      <span className="truncate text-muted-foreground">{item.projectName}</span>
      <span className={cn("ml-auto flex items-center gap-1 text-muted-foreground", isPullRequest && "max-sm:ml-0 max-sm:w-full")} title={item.waitingSince}>
        <Clock className="h-3.5 w-3.5" />
        {t(`pending.waiting.${waiting.key}`, waiting.params)}
      </span>
    </div>
  );
}

/** An approval request: the question leads, and each answer is a button. */
function ApprovalRequestRow({
  item,
  request,
  now,
  onChoose,
}: {
  item: PendingItem;
  request: NonNullable<PendingItem["request"]>;
  now: number;
  onChoose: (option: ApprovalOption) => void;
}) {
  const t = useTranslations();

  return (
    <Card data-testid="pending-item" data-type={item.type} data-key={item.key} className="gap-0 py-0">
      <CardContent className="flex min-w-0 flex-col gap-2.5 p-4">
        <PendingRowHeader item={item} now={now} />

        <ApprovalRequestCard
          request={request}
          onChoose={item.actions.includes("answer_request") ? onChoose : undefined}
          meta={
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className={`flex min-w-0 items-center gap-1 ${WRAP_ANYWHERE}`}>
                <Bot className="h-3.5 w-3.5 shrink-0" />
                {t("pending.actor", { name: item.actor?.name || t("pending.unknownActor") })}
              </span>
              <span className={`min-w-0 ${WRAP_ANYWHERE}`}>
                {t("approvalRequests.onItem", { targetType: item.entity.type })}{" "}
                <Link href={entityHref(item)} className="font-medium text-foreground hover:text-primary hover:underline">
                  {item.entity.title || t("pending.untitled")}
                </Link>
              </span>
            </div>
          }
        >
          <div className="flex">
            <Button asChild size="sm" variant="ghost" className="gap-1.5 text-muted-foreground">
              <Link href={entityHref(item)}>{t("pending.actions.open")}</Link>
            </Button>
          </div>
        </ApprovalRequestCard>
      </CardContent>
    </Card>
  );
}

function impactChips(item: PendingItem, t: ReturnType<typeof useTranslations>): string[] {
  const { impact } = item;
  const chips: string[] = [];
  if (impact.tasks !== undefined) chips.push(t("pending.impact.tasks", { count: impact.tasks }));
  if (impact.documents !== undefined) chips.push(t("pending.impact.documents", { count: impact.documents }));
  if (impact.unblockedTasks) chips.push(t("pending.impact.unblockedTasks", { count: impact.unblockedTasks }));
  if (impact.stalledItems) chips.push(t("pending.impact.stalledItems", { count: impact.stalledItems }));
  if (impact.ideaCanProceed) chips.push(t("pending.impact.ideaCanProceed"));
  if (impact.workers) chips.push(t("pending.impact.workers", { count: impact.workers }));
  return chips;
}

const ACTION_STYLE: Record<DialogKind, { icon: typeof Check; className: string; variant: "default" | "outline" }> = {
  approve_proposal: { icon: Check, variant: "default", className: "bg-[#5A9E6F] hover:bg-[#4A8E5F] text-white dark:bg-[#3F7A52] dark:hover:bg-[#4A8E5F]" },
  verify_task: { icon: Check, variant: "default", className: "bg-[#5A9E6F] hover:bg-[#4A8E5F] text-white dark:bg-[#3F7A52] dark:hover:bg-[#4A8E5F]" },
  reject_proposal: { icon: X, variant: "outline", className: "text-[#D32F2F] dark:text-[#F08078]" },
  reopen_task: { icon: RotateCcw, variant: "outline", className: "" },
  confirm_swarm_plan: { icon: Network, variant: "default", className: SWARM_CONFIRM_BUTTON },
  cancel_swarm_plan: { icon: X, variant: "outline", className: "text-[#D32F2F] dark:text-[#F08078]" },
};

const ACTION_LABEL: Record<DialogKind, string> = {
  approve_proposal: "pending.actions.approve",
  reject_proposal: "pending.actions.reject",
  verify_task: "pending.actions.verify",
  reopen_task: "pending.actions.reopen",
  confirm_swarm_plan: "pending.actions.confirmSwarm",
  cancel_swarm_plan: "pending.actions.cancelSwarm",
};

function ActionButton({ action, onClick }: { action: DialogKind; onClick: () => void }) {
  const t = useTranslations();
  const style = ACTION_STYLE[action];
  const Icon = style.icon;
  return (
    <Button size="sm" variant={style.variant} className={`gap-1.5 ${style.className}`} onClick={onClick} data-testid={`pending-action-${action}`}>
      <Icon className="h-4 w-4" />
      {t(ACTION_LABEL[action])}
    </Button>
  );
}

// ===== Confirm dialog =====

const DIALOG_COPY: Record<NoteDialogKind, { title: string; description: string }> = {
  approve_proposal: { title: "pending.dialog.approveTitle", description: "pending.dialog.approveDescription" },
  reject_proposal: { title: "pending.dialog.rejectTitle", description: "pending.dialog.rejectDescription" },
  reopen_task: { title: "pending.dialog.reopenTitle", description: "pending.dialog.reopenDescription" },
};

export function PendingActionDialog({
  item,
  kind,
  onOpenChange,
  onDone,
  onStale,
}: {
  item: PendingItem;
  kind: NoteDialogKind;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
  onStale: () => void;
}) {
  const t = useTranslations();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<TaskBlocker[] | null>(null);
  const [isPending, startTransition] = useTransition();
  const [approvalScope, setApprovalScope] = useState<ApprovalScopeData | null>(null);
  const [acceptanceScope, setAcceptanceScope] = useState<AcceptanceScopeData | null>(null);
  const [scopeError, setScopeError] = useState(false);
  const reviewNotice = useReviewNotice("proposal", item.entity.uuid, kind === "approve_proposal");
  const designCheck = useDesignCheck(item.entity.uuid, kind === "approve_proposal", item.hasDesigns === true);
  const isProposal = kind === "approve_proposal" || kind === "reject_proposal";
  const noteRequired = kind === "reject_proposal";

  useEffect(() => {
    let cancelled = false;
    const load = isProposal
      ? getProposalScopeAction(item.entity.uuid).then((r) => {
          if (cancelled) return;
          if (r.success) setApprovalScope(r.data);
          else setScopeError(true);
        })
      : getTaskAcceptanceScopeAction(item.entity.uuid).then((r) => {
          if (cancelled) return;
          if (r.success) setAcceptanceScope(r.data);
          else setScopeError(true);
        });
    load.catch(() => !cancelled && setScopeError(true));
    return () => {
      cancelled = true;
    };
  }, [isProposal, item.entity.uuid]);

  const run = () => {
    setError(null);
    setBlockers(null);
    startTransition(async () => {
      let result: PendingActionResult;
      const trimmed = note.trim() || undefined;
      // What the window showed. Nothing without a list: the server then checks the designs on its own.
      const designs = designCheck.shown();
      // Without a list the approve call has the arguments it had before the design check.
      switch (kind) {
        case "approve_proposal":
          result = await approveProposalFromPending(item.entity.uuid, item.version, trimmed, ...(designs ? [designs] : []));
          break;
        case "reject_proposal":
          result = await rejectProposalFromPending(item.entity.uuid, item.version, trimmed);
          break;
        case "reopen_task":
          result = await reopenTaskFromPending(item.entity.uuid, item.version, trimmed);
          break;
      }
      if (result.success) {
        const notice = result.openItemsPreserved ? "tasks.needsAssigneeWithOpenItems" : "tasks.needsAssignee";
        toast.success(t(result.needsAssignee ? notice : `pending.toast.${kind}`));
        if (result.warning === "noteFailed") toast.warning(t("pending.toast.noteFailed"));
        onDone();
        return;
      }
      if (result.code === "stale") {
        toast.warning(t("pending.stale"));
        onStale();
        return;
      }
      if (result.blockers) {
        setError(t("tasks.dependencyBlocked"));
        setBlockers(result.blockers);
        return;
      }
      if (result.designCheck) {
        // Not approved because of its designs: the window stays open with the new list, and the note is kept.
        designCheck.refuse(result.designCheck, designs !== undefined);
        // Without a list before, no design can have changed "while the window was open": say what was refused.
        if (!designs) setError(result.error || t("pending.actionFailed"));
        return;
      }
      setError(result.error || t("pending.actionFailed"));
    });
  };

  const scopeReady = isProposal ? approvalScope : acceptanceScope;
  const copy = DIALOG_COPY[kind];

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <NoteDialogContent
        // Wide while the check lists designs with their pictures, the width of a window without designs otherwise.
        className={designCheckIsWide(designCheck) ? "sm:max-w-2xl" : "sm:max-w-lg"}
        data-testid="pending-action-dialog"
        confirmRef={confirmRef}
        footer={
          <>
            <DesignCheckConfirm state={designCheck} busy={isPending} />
            <Button variant="outline" onClick={() => onOpenChange(false)} className="border-border text-muted-foreground">
              {t("pending.dialog.cancel")}
            </Button>
            <Button
              ref={confirmRef}
              onClick={run}
              disabled={isPending || (noteRequired && !note.trim()) || designCheck.blocksApproval}
              variant={kind === "reject_proposal" ? "destructive" : "default"}
              className={ACTION_STYLE[kind].variant === "default" ? ACTION_STYLE[kind].className : ""}
              data-testid="pending-dialog-confirm"
            >
              {isPending ? t("pending.dialog.processing") : t(ACTION_LABEL[kind])}
            </Button>
          </>
        }
      >
        <DialogHeader>
          <DialogTitle>{t(copy.title)}</DialogTitle>
          <DialogDescription>{t(copy.description, { title: item.entity.title })}</DialogDescription>
        </DialogHeader>

        <SummaryWithReviewNotice ready={scopeError || !!scopeReady} notice={reviewNotice} targetType="proposal">
          {scopeError ? (
            <p className="text-xs text-muted-foreground">{t("pending.scope.loadFailed")}</p>
          ) : approvalScope ? (
            <ApprovalScope scope={approvalScope} />
          ) : acceptanceScope ? (
            <AcceptanceScope scope={acceptanceScope} />
          ) : null}
        </SummaryWithReviewNotice>
        <DesignCheckBlock state={designCheck} busy={isPending} />

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pending-note" className="text-xs text-muted-foreground">
            {noteRequired ? t("pending.dialog.reasonLabel") : t("pending.dialog.noteLabel")}
          </Label>
          <Textarea
            id="pending-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={noteRequired ? t("pending.dialog.reasonPlaceholder") : t("pending.dialog.notePlaceholder")}
            className="min-h-[80px] border-border"
          />
        </div>

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {blockers && <BlockerList blockers={blockers} />}
      </NoteDialogContent>
    </Dialog>
  );
}

// ===== Swarm plan confirm / cancel (add-swarm-run-single-agent §4) =====

export function SwarmPlanPendingDialog({
  item,
  kind,
  onOpenChange,
  onDone,
}: {
  item: PendingItem;
  kind: SwarmDialogKind;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // Same idempotency contract as the plan-card dialog: one key per dialog lifetime.
  const [idempotencyKey] = useState(newIdempotencyKey);
  const runUuid = item.swarmRun?.uuid ?? item.key.replace(/^swarm_plan_pending:/, "");
  const confirming = kind === "confirm_swarm_plan";
  // Synchronous double-click guard (isPending only flips after the next render).
  const inFlight = useRef(false);
  const swarmModal = useSwarmModalOptional();
  // The full plan (workers, budget, limits) — the user confirms what will run, not only the goal.
  const [detail, setDetail] = useState<SwarmRunDetailDTO | null>(null);
  const [clientType, setClientType] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchSwarmRun(runUuid).then((r) => {
      if (cancelled || !r.ok || !Array.isArray(r.data?.workers)) return;
      setDetail(r.data);
      void fetchSwarmEligibility(r.data.targetType as SwarmTargetType, r.data.targetUuid).then((e) => {
        if (!cancelled && e.ok) setClientType(e.data.connection?.clientType ?? null);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [runUuid]);

  const run = () => {
    if (isPending || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      const result = await (confirming
        ? confirmSwarmPlanFromPending(runUuid, item.version, idempotencyKey)
        : cancelSwarmPlanFromPending(runUuid, item.version)
      ).finally(() => { inFlight.current = false; });
      if (result.success) {
        toast.success(t(`pending.toast.${kind}`));
        onDone();
        return;
      }
      if (result.code === "stale") {
        toast.warning(t("pending.stale"));
        onDone();
        return;
      }
      setError(result.swarmCode ? swarmErrorText(t, result.swarmCode, "swarm.") : t("pending.actionFailed"));
    });
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] min-w-0 flex-col sm:max-w-xl" data-testid="pending-swarm-dialog">
        <DialogHeader className="min-w-0 shrink-0 [overflow-wrap:anywhere]">
          <DialogTitle>{t(confirming ? "pending.dialog.swarmConfirmTitle" : "pending.dialog.swarmCancelTitle")}</DialogTitle>
          <DialogDescription className="line-clamp-3" title={item.entity.title}>
            {t(confirming ? "pending.dialog.swarmConfirmDescription" : "pending.dialog.swarmCancelDescription", { title: item.entity.title })}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden [overflow-wrap:anywhere]" data-testid="pending-swarm-body">
          {detail ? (
            <PlanSummary plan={planSummaryFromRun(detail)} clientType={clientType} planVersion={detail.planVersion} />
          ) : item.swarmRun ? (
            <div className="flex flex-col gap-2">
              <p className="whitespace-pre-wrap rounded-md bg-secondary px-3 py-2 text-sm text-foreground">{item.swarmRun.goal}</p>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("swarm.loading")}
              </p>
            </div>
          ) : null}
        </div>
        {error && (
          <p role="alert" className="shrink-0 text-xs text-destructive [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
        <DialogFooter className="shrink-0 gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="border-border text-muted-foreground">
            {t("pending.dialog.cancel")}
          </Button>
          {swarmModal && (
            <Button
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => {
                onOpenChange(false);
                swarmModal.openSwarmRun(runUuid);
              }}
              data-testid="pending-dialog-open-swarm"
            >
              {t("pending.actions.openSwarm")}
            </Button>
          )}
          <Button
            onClick={run}
            disabled={isPending}
            variant={confirming ? "default" : "destructive"}
            className={confirming ? ACTION_STYLE.confirm_swarm_plan.className : ""}
            data-testid="pending-dialog-confirm"
          >
            {isPending ? t("pending.dialog.processing") : t(ACTION_LABEL[kind])}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
