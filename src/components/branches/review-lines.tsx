"use client";

// What "Branches and PRs" says under a pull request of a shared branch: what is missing, the final review and the size.

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck, CircleCheck, FileSearch, GitBranch, GitCommitHorizontal, Hourglass, Info, ListChecks, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { IdeaReviewView, PullRequestReviewView } from "@/services/pull-request-review-view.service";
import { Warning } from "./record-parts";

const good = "text-green-700 dark:text-[#6FD19A]";

function Line({ icon: Icon, iconClass = "text-muted-foreground", muted, children }: { icon: LucideIcon; iconClass?: string; muted?: boolean; children: ReactNode }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-xs leading-[18px]", muted ? "text-muted-foreground" : "text-foreground")}>
      <Icon aria-hidden="true" className={cn("mt-[3px] size-3 shrink-0", iconClass)} />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

function MissingList({ group: { tasks, missing, missingPullRequests }, isDraft }: { group: PullRequestReviewView["group"]; isDraft: boolean }) {
  const t = useTranslations("branches.review");
  return (
    <div className="space-y-1">
      <p className="text-[11px] leading-[17px] text-muted-foreground">{t(isDraft ? "missingDraft" : "missingOpen")}</p>
      <ul className="space-y-1">
        {missing.includes("tasks_open") && <li><Line icon={ListChecks}>{t("tasksOpen", { count: tasks.total - tasks.finished, total: tasks.total })}</Line></li>}
        {missing.includes("final_review") && <li><Line icon={FileSearch}>{t("finalReviewMissing")}</Line></li>}
        {missing.includes("new_commits") && <li><Line icon={GitCommitHorizontal}>{t("newCommits")}</Line></li>}
        {missingPullRequests.map(({ repository, closed }) => (
          <li key={repository}><Line icon={GitBranch}>{t(closed ? "onlyClosed" : "noPullRequest", { repository })}</Line></li>
        ))}
      </ul>
    </div>
  );
}

function FinalReview({ reviewedSha, reviewedAt, reviewedBy, muted }: { reviewedSha: string; reviewedAt: string; reviewedBy: PullRequestReviewView["reviewedBy"]; muted: boolean }) {
  const t = useTranslations("branches.review");
  const values = {
    date: new Date(reviewedAt).toLocaleString(useLocale(), { dateStyle: "medium", timeStyle: "short" }),
    commit: reviewedSha.slice(0, 7),
    time: (date: ReactNode) => <time dateTime={reviewedAt}>{date}</time>,
  };
  return (
    <Line icon={BadgeCheck} iconClass={muted ? undefined : good} muted={muted}>
      {reviewedBy?.name ? t.rich("passedBy", { ...values, name: reviewedBy.name }) : t.rich("passed", values)}
    </Line>
  );
}

export function ReviewLines({ review, sizeLimits, host }: { review: PullRequestReviewView; sizeLimits: IdeaReviewView["sizeLimits"]; host: string }) {
  const t = useTranslations("branches.review");
  const { state, group, reviewedSha, reviewedAt, reviewedBy, size, source } = review;
  const isDraft = state === "draft";
  return (
    <>
      {(isDraft || state === "not_finished") && group.missing.length > 0 && <MissingList group={group} isDraft={isDraft} />}
      {isDraft && group.canLeaveDraft && <Line icon={CircleCheck} iconClass={good}>{t("nothingMissing")}</Line>}
      {reviewedSha && reviewedAt && <FinalReview {...{ reviewedSha, reviewedAt, reviewedBy }} muted={state === "merged" || state === "closed"} />}
      {state === "in_review" && (source === "host"
        ? <Line icon={Hourglass} muted>{t("waitingForHost", { host })}</Line>
        : <Line icon={Info} muted>{t("approvalNotSeen", { host })}</Line>)}
      {size?.tooLarge && <Warning>{t("large", { lines: size.lines, files: size.files, maxLines: sizeLimits.lines, maxFiles: sizeLimits.files })}</Warning>}
    </>
  );
}
