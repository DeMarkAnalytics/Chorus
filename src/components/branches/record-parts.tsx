"use client";

// The parts of one branch record that "Branches and PRs" and the sets of tasks both show.

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Bot, Check, CircleCheck, CircleDashed, Clock, ExternalLink, Eye, FileDiff, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, TriangleAlert,
  User, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import type { BranchView } from "@/services/idea-branches/view.service";
import type { TaskBlockPullRequest } from "@/lib/task-block";
import { awaitedLabel, type PullRequestLabel } from "@/services/idea-branches/shown-pull-request";
import type { PrState } from "@/services/pull-request-review.service";
import { gitHost } from "./git-hosts";

type Status = BranchView["status"];
type Problem = NonNullable<Status["problem"]>;

const STATUS: Record<PullRequestStatus, { icon: LucideIcon; className: string }> = {
  draft: { icon: GitPullRequestDraft, className: "bg-[#F1EFEA] text-[#57534E] dark:bg-[#37322F] dark:text-[#D6CFC7]" },
  open: { icon: GitPullRequest, className: "bg-blue-100 text-blue-700 dark:bg-[#1B3552] dark:text-[#5AA9F0]" },
  approved: { icon: CircleCheck, className: "bg-green-100 text-green-700 dark:bg-[#14281A] dark:text-[#6FD19A]" },
  merged: { icon: GitMerge, className: "bg-purple-100 text-purple-700 dark:bg-[#2B1F3D] dark:text-[#C4A1F5]" },
  closed: { icon: GitPullRequestClosed, className: "bg-red-100 text-red-700 dark:bg-[#3A1A1A] dark:text-[#F28B8B]" },
};
const dashed = "border-dashed border-border bg-transparent text-muted-foreground";
const REVIEW_STATE: Record<PrState, { icon: LucideIcon; className: string }> = {
  unknown: { icon: Clock, className: dashed },
  draft: STATUS.draft,
  not_finished: { icon: TriangleAlert, className: "bg-amber-100 text-amber-800 dark:bg-[#33290F] dark:text-[#F2C46D]" },
  new_commits: { icon: GitCommitHorizontal, className: "bg-[#FFF3E0] text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]" },
  in_review: { icon: Eye, className: STATUS.open.className },
  ready: { icon: CircleCheck, className: STATUS.approved.className },
  merged: STATUS.merged,
  closed: STATUS.closed,
};
const LABEL: Record<PullRequestLabel, { icon: LucideIcon; className: string }> = {
  draft: STATUS.draft,
  waiting_for_review: STATUS.open,
  changes_requested: { icon: FileDiff, className: REVIEW_STATE.not_finished.className },
  // Not green: something still stops the merge.
  approved: { icon: Check, className: STATUS.open.className },
  ready: REVIEW_STATE.ready,
  merged: STATUS.merged,
  closed: STATUS.closed,
};
// Problems of one record. The problems of the whole connection are said once, above the repositories.
const ROW_PROBLEMS: Problem[] = ["no_access", "timeout", "upstream"];

const DAY_MS = 24 * 60 * 60_000;
export const badgeClass = "h-[19px] rounded-full px-2 py-0 text-[11px]";
const warningText = "text-xs leading-[18px] text-amber-800 dark:text-[#F2C26B]";

/** The problem that is said under the record itself, or null. */
export const rowProblem = (status: Pick<Status, "problem">): Problem | null =>
  (status.problem && ROW_PROBLEMS.includes(status.problem) ? status.problem : null);

export function Warning({ children }: { children: string }) {
  return (
    <p className={cn("flex items-start gap-2", warningText)}>
      <TriangleAlert aria-hidden="true" className="mt-[3px] size-3 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function PullRequestStatusBadge({ status }: { status: PullRequestStatus }) {
  const t = useTranslations("branches");
  const { icon: Icon, className } = STATUS[status];
  return <Badge className={cn(badgeClass, "border-0", className)}><Icon aria-hidden="true" />{t(`status.${status}`)}</Badge>;
}

/** The label of a pull request of its own, from `shownPullRequest`. */
export function PullRequestLabelBadge({ label }: { label: PullRequestLabel }) {
  const t = useTranslations("branches.label");
  const { icon: Icon, className } = LABEL[label];
  return <Badge className={cn(badgeClass, "border-0", className)}><Icon aria-hidden="true" />{t(label)}</Badge>;
}

/** The review state of a pull request on a shared branch, as the server worked it out. */
export function ReviewStateBadge({ state }: { state: PrState }) {
  const t = useTranslations("branches.review");
  const { icon: Icon, className } = REVIEW_STATE[state];
  return <Badge className={cn(badgeClass, className)}><Icon aria-hidden="true" />{t(`state.${state}`)}</Badge>;
}

/** Beside "Done": every task of the idea is finished, but a pull request still has to be merged. `row`: in a list of ideas. */
export function NotMergedYetBadge({ row = false }: { row?: boolean }) {
  const t = useTranslations("branches");
  const Tag = row ? "span" : Badge;
  return (
    <Tag data-testid="pr-not-merged-yet" className={row
      ? "flex shrink-0 items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-[11px] text-[#C47A20] dark:text-[#E0A050]"
      : "bg-amber-100 text-amber-800 dark:bg-[#33290F] dark:text-[#F2C46D]"}>
      <GitPullRequest aria-hidden="true" className={row ? "size-2.5" : undefined} />{t("notMergedYet")}
    </Tag>
  );
}

/** The pull request that a blocked task waits for. `as`: a link with its full name, or text without the owner where the whole card is a link. */
export function AwaitedPullRequest({ pullRequest, as, className }: { pullRequest: TaskBlockPullRequest; as: "link" | "text"; className?: string }) {
  const label = awaitedLabel(pullRequest);
  const name = pullRequest.name.replace(/#(\d+)$/, " #$1");
  return (
    <span className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1", className)}>
      {label && <PullRequestLabelBadge label={label} />}
      {as === "text"
        ? <span className="min-w-0 text-[11px] font-medium text-foreground wrap-anywhere">{name.slice(name.lastIndexOf("/") + 1)}</span>
        : <TextLink href={pullRequest.url}>{name}</TextLink>}
    </span>
  );
}

/** A link in the text colour that leaves Chorus. On a phone it is high enough for a finger. */
export function TextLink({ href, icon = true, children }: { href: string; icon?: boolean; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer"
      className="min-w-0 font-medium text-foreground wrap-anywhere max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
      <span className="underline underline-offset-2">{children}</span>
      {icon && <ExternalLink aria-hidden="true" className="ml-1 inline size-3 shrink-0" />}
    </a>
  );
}

/** One line of text with its icon, below a label. */
export function Line({ icon: Icon, iconClass = "text-muted-foreground", muted, children }: { icon: LucideIcon; iconClass?: string; muted?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex items-start gap-1.5 text-xs leading-[18px]", muted ? "text-muted-foreground" : "text-foreground")}>
      <Icon aria-hidden="true" className={cn("mt-[3px] size-3 shrink-0", iconClass)} />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </div>
  );
}

/** For a branch that has no pull request yet. */
export function NoPullRequestBadge() {
  const t = useTranslations("branches");
  return <Badge variant="outline" className={cn(badgeClass, "border-dashed text-muted-foreground")}><CircleDashed aria-hidden="true" />{t("noPullRequest")}</Badge>;
}

/** "PR #14" as a link to the Git host, or as text when the link is not known. `muted`: the pull request is merged or closed. */
export function PullRequestLink({ pullRequest, muted }: { pullRequest: { number: number; url: string | null }; muted?: boolean }) {
  const t = useTranslations("branches");
  const name = t("pullRequestName", { number: String(pullRequest.number) });
  if (!pullRequest.url) return <span className="text-xs font-medium text-muted-foreground">{name}</span>;
  return (
    <a href={pullRequest.url} target="_blank" rel="noopener noreferrer"
      className={cn("flex items-center gap-1 text-xs font-medium hover:underline", muted ? "text-muted-foreground" : "text-primary")}>
      {name}<ExternalLink aria-hidden="true" className="size-3" />
    </a>
  );
}

/** Where the status comes from: the Git host, or who reported it, and when. */
export function SourceLine({ status, hostId, now }: { status: Pick<Status, "source" | "at" | "by">; hostId: string; now: number }) {
  const t = useTranslations("branches");
  const locale = useLocale();
  if (!status.source) return null;
  const host = gitHost(hostId);
  const Icon = status.source === "host" ? host.icon : status.by?.type === "user" ? User : Bot;
  const at = status.at ? new Date(status.at) : null;
  const date = at?.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const age = at ? now - at.getTime() : 0;
  const minutes = Math.floor(age / 60_000);
  const time = age >= DAY_MS ? date
    : minutes >= 60 ? t("hoursAgo", { count: Math.floor(minutes / 60) }) : minutes >= 1 ? t("minutesAgo", { count: minutes }) : t("justNow");
  const source = status.source === "host" ? host.name : status.by?.name ? t("reportedBy", { name: status.by.name }) : t("reported");
  return (
    <p className="flex items-start gap-1.5 text-[11px] leading-[17px] text-muted-foreground">
      <Icon aria-hidden="true" className="mt-[2.5px] size-3 shrink-0" />
      <span className="min-w-0">{source}{at && <> · <time dateTime={at.toISOString()} title={date}>{time}</time></>}</span>
    </p>
  );
}
