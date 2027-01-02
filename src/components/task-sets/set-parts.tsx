"use client";

// The parts that every screen about sets of tasks shares: the badge for a set's state, the heading of a set,
// and the row for a task or pull request that a set waits for.

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CircleCheck, CircleDot, CirclePlay, GitBranch, Hourglass, ListChecks, Lock, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { gitHost } from "@/components/branches/git-hosts";
import {
  badgeClass, NoPullRequestBadge, PullRequestLabelBadge, PullRequestLink, PullRequestStatusBadge, rowProblem, SourceLine, Warning,
} from "@/components/branches/record-parts";
import { isHiddenTaskLink } from "@/lib/task-links";
import { BLOCKER_STATUS_COLORS, BLOCKER_STATUS_FALLBACK, TASK_PANEL_STATUS_COLORS, TASK_STATUS_KEYS } from "@/lib/task-status-style";
import { cn } from "@/lib/utils";
import type { AwaitedPullRequestView, AwaitedTaskView, TaskSetView } from "@/services/task-set-view.service";

/** How often a section about sets reads them again without an event. */
export const RELOAD_MS = 60_000;
/** Events within this time become one read: each read works out every set of the proposal. */
export const COMBINE_MS = 1_000;

type SetStateName = TaskSetView["state"];
type WaitingFor = TaskSetView["waitingFor"];

const STATE: Record<SetStateName, { icon: LucideIcon; className: string }> = {
  waiting: { icon: Hourglass, className: "border-0 bg-amber-100 text-amber-800 dark:bg-[#33290F] dark:text-[#F2C46D]" },
  can_start: { icon: CirclePlay, className: "border-0 bg-blue-100 text-blue-700 dark:bg-[#1B3552] dark:text-[#5AA9F0]" },
  in_progress: { icon: CircleDot, className: "border-0 bg-[#E8F5E9] text-[#3F7D53] dark:bg-[#14281A] dark:text-[#6FD19A]" },
  done: { icon: CircleCheck, className: "border-border bg-transparent text-muted-foreground" },
};

/** The state of a set, as the server worked it out. */
export function SetStateBadge({ state }: { state: SetStateName }) {
  const t = useTranslations("taskSets");
  const { icon: Icon, className } = STATE[state];
  return <Badge variant="outline" className={cn(badgeClass, "shrink-0", className)}><Icon aria-hidden="true" />{t(`state.${state}`)}</Badge>;
}

/** "Set 2" in its frame. */
export function SetLabel({ position }: { position: number }) {
  const t = useTranslations("taskSets");
  return (
    <span className="shrink-0 rounded-sm border border-border bg-card px-1.5 text-[11px] font-semibold leading-[18px] text-foreground">{t("label", { position })}</span>
  );
}

export const setCard = "space-y-2 rounded-lg border border-border bg-background p-3";

/** "Set 2", the title and the state. `children` go under the reason. */
export function SetCard({ set, children, className }: {
  set: Pick<TaskSetView, "position" | "title" | "reason" | "state">;
  children?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("taskSets");
  return (
    <div className={cn(setCard, className)}>
      <div className="flex items-start gap-2">
        <SetLabel position={set.position} />
        <span className="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground wrap-anywhere">{set.title}</span>
        <SetStateBadge state={set.state} />
      </div>
      {set.reason && (
        <p className="text-xs leading-[18px] text-foreground wrap-anywhere">
          <span className="text-muted-foreground">{t("reason")}</span> {set.reason}
        </p>
      )}
      {children}
    </div>
  );
}

/** "1 task and 2 PRs": what a set waits for, counted. A branch without a pull request is counted on its own. */
export function useAwaitedCount(): (waitingFor: WaitingFor) => string {
  const t = useTranslations("taskSets");
  return (waitingFor) => {
    // A hidden record counts as a pull request: its kind isn't shown either.
    const branches = waitingFor.pullRequests.filter((record) => !isHiddenTaskLink(record) && !record.pullRequest).length;
    const pullRequests = waitingFor.pullRequests.length - branches;
    const [first = "", second, third] = [
      waitingFor.tasks.length && t("count.tasks", { count: waitingFor.tasks.length }),
      pullRequests && t("count.pullRequests", { count: pullRequests }),
      branches && t("count.branches", { count: branches }),
    ].filter((part): part is string => Boolean(part));
    return third ? t("count.three", { first, second, third }) : second ? t("count.two", { first, second }) : first;
  };
}

const row = "rounded-md border border-border bg-card";
const earlierSet = "shrink-0 text-[11px] leading-[17px] text-muted-foreground";

function HiddenRow({ children }: { children: string }) {
  return (
    <li className={cn(row, "flex items-center gap-2 px-2.5 py-2")}>
      <Lock aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">{children}</span>
    </li>
  );
}

function TaskRow({ task, showSet, colors }: { task: AwaitedTaskView; showSet: boolean; colors: "panel" | "blocker" }) {
  const t = useTranslations();
  const color = colors === "panel" ? TASK_PANEL_STATUS_COLORS[task.status] ?? "" : BLOCKER_STATUS_COLORS[task.status] ?? BLOCKER_STATUS_FALLBACK;
  return (
    <li className={cn(row, "flex items-center gap-2 px-2.5 py-1.5")}>
      <ListChecks aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-xs leading-[18px] text-foreground" title={task.title}>{task.title}</span>
      {showSet && <span className={earlierSet}>{t("taskSets.label", { position: task.setPosition })}</span>}
      <Badge className={cn("shrink-0 text-[10px]", color)}>{t(`status.${TASK_STATUS_KEYS[task.status] ?? task.status}`)}</Badge>
    </li>
  );
}

function PullRequestRow({ record, showSet, position, now }: { record: AwaitedPullRequestView; showSet: boolean; position: number; now: number }) {
  const t = useTranslations();
  const { icon: HostIcon, name: host } = gitHost(record.hostId);
  const problem = rowProblem(record.status);
  return (
    <li className={cn(row, "flex flex-col gap-1.5 p-2.5")}>
      <div className="flex items-start gap-2">
        <HostIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 text-xs font-medium leading-[18px] text-foreground wrap-anywhere">{record.repository}</span>
        {showSet && <span className={earlierSet}>{t("taskSets.label", { position: record.setPosition })}</span>}
      </div>
      {!record.pullRequest && (
        <div className="flex items-start gap-2">
          <GitBranch aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 font-mono text-xs leading-[18px] text-foreground wrap-anywhere">{record.branch}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {record.label ? <PullRequestLabelBadge label={record.label} /> : record.status.status ? <PullRequestStatusBadge status={record.status.status} /> : !record.pullRequest && <NoPullRequestBadge />}
        {record.pullRequest && <PullRequestLink pullRequest={record.pullRequest} />}
      </div>
      <SourceLine status={record.status} hostId={record.hostId} now={now} />
      {record.closed && <Warning>{t("taskSets.closedWithoutMerging", { position })}</Warning>}
      {problem && <Warning>{t(`branches.problems.${problem}`, { host })}</Warning>}
    </li>
  );
}

interface AwaitedListProps {
  waitingFor: WaitingFor;
  /** The position of the set that waits. */
  position: number;
  /** The time that "3 h ago" is counted from. */
  now: number;
  /** The task panel's status colours, or those of the list of blocking tasks. */
  colors?: "panel" | "blocker";
  /** Names the list for a screen reader. */
  label: string;
}

/** The tasks and then the branches and pull requests that a set waits for. Each names its set when they come from more than one. */
export function AwaitedList({ waitingFor, position, now, colors = "panel", label }: AwaitedListProps) {
  const t = useTranslations();
  const positions = new Set([...waitingFor.tasks, ...waitingFor.pullRequests].flatMap((item) => (isHiddenTaskLink(item) ? [] : [item.setPosition])));
  const showSet = positions.size > 1;
  return (
    <ul aria-label={label} className="space-y-1.5">
      {waitingFor.tasks.map((task, index) => (isHiddenTaskLink(task)
        ? <HiddenRow key={`task-${index}`}>{t("tasks.hiddenLinkedTask")}</HiddenRow>
        : <TaskRow key={task.uuid} task={task} showSet={showSet} colors={colors} />))}
      {waitingFor.pullRequests.map((record, index) => (isHiddenTaskLink(record)
        ? <HiddenRow key={`record-${index}`}>{t("taskSets.hiddenRecord")}</HiddenRow>
        : <PullRequestRow key={record.uuid} record={record} showSet={showSet} position={position} now={now} />))}
    </ul>
  );
}
