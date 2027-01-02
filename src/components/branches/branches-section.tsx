"use client";

import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink, GitBranch, ListChecks, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCanEditProject } from "@/contexts/project-access-context";
import { useRealtimeEntityEvent, useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { useCombinedCalls } from "@/hooks/use-combined-calls";
import { useReplyOrder } from "@/hooks/use-reply-order";
import { authFetch } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import type { BranchView, IdeaRepositoryView, RepositoryRef } from "@/services/idea-branches/view.service";
import { shownPullRequest } from "@/services/idea-branches/shown-pull-request";
import type { PullRequestWatchView } from "@/services/pull-request-watch.service";
import type { IdeaReviewView, PullRequestReviewView, PullRequestStateView, ReviewSection } from "@/services/pull-request-review-view.service";
import { COMBINE_MS, SetLabel } from "@/components/task-sets/set-parts";
import { CopyBranchButton } from "./copy-branch-button";
import { gitHost } from "./git-hosts";
import { PullRequestLines, WatchNote } from "./pull-request-lines";
import { badgeClass, NoPullRequestBadge, PullRequestLabelBadge, PullRequestLink, ReviewStateBadge, rowProblem, SourceLine, Warning } from "./record-parts";
import { RecordDialog, RemoveDialog } from "./record-dialogs";
import { ReviewLines } from "./review-lines";

export type RecordView = Omit<BranchView, "pullRequest"> & {
  tasks?: IdeaRepositoryView["branches"][number]["tasks"];
  /** `watch`: only on a task's page. */
  pullRequest: (NonNullable<BranchView["pullRequest"]> & Partial<PullRequestWatchView>) | null;
};
type RepositoryView = RepositoryRef & { branches: RecordView[] };
type Problem = NonNullable<BranchView["status"]["problem"]>;
/** What the server says about shared pull requests. A task's page gets only the states of its own ones. */
type ReviewView = IdeaReviewView | { pullRequests: PullRequestStateView[]; sections?: undefined; needsAssignee?: undefined; sizeLimits?: undefined };
type OpenDialog = { type: "add" } | { type: "edit" | "remove"; repository: RepositoryRef; record: RecordView } | { type: "removeRepository"; repository: RepositoryRef };

// Problems of the whole connection, most important first. They are said once, above the repositories.
const CONNECTION_PROBLEMS: Problem[] = ["not_connected", "token_unreadable", "auth", "rate_limited"];

const RELOAD_MS = 60_000;
const iconButton = "size-6 text-muted-foreground";
const trashIcon = "size-3.5 text-destructive dark:text-[#F28B8B]";

interface RecordRowProps {
  record: RecordView;
  hostId: string;
  /** Its state on a shared branch, instead of the plain status. */
  review?: PullRequestStateView | PullRequestReviewView;
  sizeLimits?: IdeaReviewView["sizeLimits"];
  /** Marks a record in use. A pull request of its own has a label that says so. */
  showCurrent: boolean;
  now: number;
  onEdit?: (event: MouseEvent<HTMLElement>) => void;
  onRemove?: (event: MouseEvent<HTMLElement>) => void;
}

function RecordRow({ record, hostId, review, sizeLimits, showCurrent, now, onEdit, onRemove }: RecordRowProps) {
  const t = useTranslations("branches");
  const { branch, pullRequest, status, tasks } = record;
  const finished = review ? review.state === "merged" || review.state === "closed" : record.finished;
  const name = pullRequest ? t("pullRequestName", { number: String(pullRequest.number) }) : branch;
  const problem = rowProblem(status);
  const { label, lines } = shownPullRequest(record, review?.state);
  return (
    <li className="flex flex-col gap-1.5 border-t border-border p-3">
      <div className="flex items-start gap-2">
        <GitBranch aria-hidden="true" className={cn("mt-0.5 size-3.5 shrink-0", finished ? "text-muted-foreground" : "text-primary")} />
        <span className={cn("min-w-0 flex-1 font-mono text-xs leading-[18px] wrap-anywhere", finished ? "text-muted-foreground" : "text-foreground")}>{branch}</span>
        {onEdit && onRemove && (
          <span className="flex shrink-0 gap-0.5">
            <Button type="button" variant="ghost" size="icon" className={iconButton} aria-label={t("edit", { name })} onClick={onEdit}><Pencil className="size-3.5" /></Button>
            <Button type="button" variant="ghost" size="icon" className={iconButton} aria-label={t("remove", { name })} onClick={onRemove}><Trash2 className={trashIcon} /></Button>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {review ? <ReviewStateBadge state={review.state} /> : label ? <PullRequestLabelBadge label={label} /> : !pullRequest && <NoPullRequestBadge />}
        {pullRequest && <PullRequestLink pullRequest={pullRequest} muted={finished} />}
        {showCurrent && !finished && (review || !pullRequest) && <Badge variant="outline" className={cn(badgeClass, "text-foreground")}>{t("current")}</Badge>}
      </div>
      {pullRequest && <PullRequestLines lines={lines} url={pullRequest.url} host={gitHost(hostId).name} />}
      {review && sizeLimits && "group" in review && <ReviewLines review={review} sizeLimits={sizeLimits} host={gitHost(hostId).name} />}
      {review?.state !== "unknown" && <SourceLine status={review ?? status} hostId={hostId} now={now} />}
      {pullRequest?.watch && !finished && <WatchNote watch={pullRequest.watch} host={gitHost(hostId).name} />}
      {!!tasks?.length && (
        <p className="flex items-start gap-1.5 text-[11px] leading-[17px] text-muted-foreground">
          <ListChecks aria-hidden="true" className="mt-[2.5px] size-3 shrink-0" />
          <span className="min-w-0 wrap-anywhere">
            {t.rich("tasks", { titles: tasks.map(({ title }) => title).join(", "), names: (titles) => <span className={cn(!finished && "text-foreground")}>{titles}</span> })}
          </span>
        </p>
      )}
      {problem && <Warning>{t(`problems.${problem}`, { host: gitHost(hostId).name })}</Warning>}
    </li>
  );
}

const noticeClass = "rounded-lg border border-[#F3D98B] bg-amber-100 px-3 py-[9px] dark:border-[#5A4216] dark:bg-[#2E2310]";

const withPullRequest = (repositories: RepositoryView[]) => repositories.flatMap(({ branches }) => branches).filter(({ pullRequest }) => pullRequest);

/** One sentence for each host that can't be read at all. */
function connectionProblems(repositories: RepositoryView[]) {
  return [...new Set(repositories.map(({ hostId }) => hostId))].flatMap((hostId) => {
    const records = withPullRequest(repositories.filter((repository) => repository.hostId === hostId));
    const problem = CONNECTION_PROBLEMS.find((code) => records.some(({ status }) => status.problem === code));
    return problem ? [{ hostId, problem, count: records.length }] : [];
  });
}

/** The records of one set, or those outside every shared branch, with their heading. */
function SectionBlock({ section: { taskSet, other }, children }: { section: ReviewSection; children: ReactNode }) {
  const t = useTranslations("branches");
  const headingId = useId();
  if (!taskSet && !other) return <div className="space-y-2.5">{children}</div>;
  return (
    <div role="group" aria-labelledby={headingId} className="space-y-2.5">
      <div id={headingId} className="flex items-start gap-2">
        {taskSet && <SetLabel position={taskSet.position} />}
        <span className="min-w-0 text-[13px] font-medium leading-5 text-foreground wrap-anywhere">{taskSet?.title ?? t("otherPullRequests")}</span>
      </div>
      {children}
    </div>
  );
}

interface BranchesSectionProps {
  /** An idea shows all records, and people who can edit it can change them. A task shows only its own. */
  targetType: "idea" | "task";
  targetUuid: string;
}

/** The recorded branches and pull requests, by repository. The caller renders the heading. */
export function BranchesSection(props: BranchesSectionProps) {
  return <Section key={`${props.targetType}:${props.targetUuid}`} {...props} />;
}

function Section({ targetType, targetUuid }: BranchesSectionProps) {
  const t = useTranslations("branches");
  const isIdea = targetType === "idea";
  const canEdit = useCanEditProject() && isIdea;
  const [repositories, setRepositories] = useState<RepositoryView[] | null>(null);
  const [review, setReview] = useState<ReviewView | null>(null);
  const [ideaBranch, setIdeaBranch] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // Gets the focus back when the dialog closes.
  const openerRef = useRef<HTMLElement>(null);

  const order = useReplyOrder(targetUuid);
  const load = useCallback(async () => {
    const mine = order.start();
    const response = await authFetch(`/api/${targetType}s/${targetUuid}/branches`, { cache: "no-store" }).catch(() => null);
    const result = await response?.json().catch(() => null);
    if (!response?.ok || !result?.success) {
      // Gone, or no longer this person's to open. Any other failure keeps what is shown until the next reload.
      if ((response?.status === 403 || response?.status === 404) && order.accept(mine)) setRepositories(null);
      setFailed(true);
      return null;
    }
    if (order.accept(mine)) {
      setRepositories(result.data.repositories);
      setReview(result.data.review ?? null);
      setIdeaBranch(result.data.ideaBranch ?? null);
      setNow(Date.now());
      setFailed(false);
    }
    return result.data as { ideaUuid?: string | null; repositories: RepositoryView[] };
  }, [order, targetType, targetUuid]);

  // Shows what is stored at once. The Git host is read in the background, and a change arrives as an event.
  useEffect(() => {
    void load().then((data) => {
      const ideaUuid = isIdea ? targetUuid : data?.ideaUuid;
      if (data && ideaUuid && withPullRequest(data.repositories).length) {
        authFetch(`/api/ideas/${ideaUuid}/branches/refresh`, { method: "POST" }).catch(() => {});
      }
    });
  }, [load, isIdea, targetUuid]);
  useRealtimeEntityEvent(targetType, targetUuid, () => { void load(); });
  // A shared pull request's state also depends on the idea's other tasks and on its final review.
  const readSoon = useCombinedCalls(() => { void load(); }, COMBINE_MS);
  useRealtimeEntityTypeEvent(["task", "idea"], ({ entityUuid }) => { if (entityUuid !== targetUuid) readSoon(); });
  // A check that changes nothing sends no event, so this keeps the time of the last check right.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void load();
    }, RELOAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!repositories) {
    return <p className="text-sm italic text-muted-foreground" role="status">{failed ? t("loadFailed") : t("loading")}</p>;
  }

  const open = (event: MouseEvent<HTMLElement>, next: OpenDialog) => {
    openerRef.current = event.currentTarget;
    setDialog(next);
  };
  const returnFocus = () => openerRef.current?.focus();
  const close = () => setDialog(null);
  const saved = () => {
    order.outdateRunning();
    close();
    void load();
  };
  const reviewByBranch = new Map(review?.pullRequests.map((pullRequest) => [pullRequest.branchUuid, pullRequest]));
  const inSection = (section: ReviewSection) => section.repositories.flatMap(({ uuid, branchUuids }) => {
    const repository = repositories.find((candidate) => candidate.uuid === uuid);
    return repository ? [{ ...repository, branches: repository.branches.filter((record) => branchUuids.includes(record.uuid)) }] : [];
  });
  const repositoryCard = (repository: RepositoryView) => {
    const { uuid, hostId, repo, url, branches } = repository;
    const { name: host, icon: HostIcon } = gitHost(hostId);
    const [unread] = isIdea ? [] : connectionProblems([repository]);
    return (
      <section key={uuid} aria-label={repo} className="overflow-hidden rounded-lg border border-border bg-background">
        <div className={cn("flex items-center gap-2 px-3", canEdit && !branches.length ? "h-[41px]" : "h-[35px]")}>
          <HostIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground" title={repo}>{repo}</span>
          <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t("openRepository", { repo, host })} className="shrink-0 rounded-sm p-1 text-muted-foreground hover:text-foreground">
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
          {canEdit && !branches.length && (
            <Button type="button" variant="ghost" size="icon" className={iconButton} aria-label={t("remove", { name: repo })} onClick={(event) => open(event, { type: "removeRepository", repository })}>
              <Trash2 className={trashIcon} />
            </Button>
          )}
        </div>
        {unread && <div role="note" className="px-3 pb-2"><Warning>{t(`problems.${unread.problem}`, { host, count: unread.count })}</Warning></div>}
        {branches.length ? (
          <ul>
            {branches.map((record) => (
              <RecordRow key={record.uuid} record={record} hostId={hostId} review={reviewByBranch.get(record.uuid)} sizeLimits={review?.sizeLimits}
                showCurrent={Boolean(review?.sections) || branches.length > 1} now={now}
                {...(canEdit && {
                  onEdit: (event) => open(event, { type: "edit", repository, record }),
                  onRemove: (event) => open(event, { type: "remove", repository, record }),
                })} />
            ))}
          </ul>
        ) : <p className="border-t border-border px-3 py-2.5 text-xs italic leading-[17px] text-muted-foreground">{t("noBranch")}</p>}
      </section>
    );
  };
  return (
    <div className={isIdea ? "space-y-2.5" : "space-y-2"}>
      {repositories.length === 0 && (ideaBranch ? (
        <div className="space-y-2 rounded-lg border border-border bg-background p-3">
          <p className="text-xs leading-[18px] text-muted-foreground">{t("goesToIdeaBranch")}</p>
          <div className="flex items-center gap-2 rounded-md border border-border bg-card py-0.5 pl-2.5 pr-1">
            <GitBranch aria-hidden="true" className="size-3 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 font-mono text-xs leading-[18px] text-foreground wrap-anywhere">{ideaBranch}</span>
            <CopyBranchButton branch={ideaBranch} />
          </div>
        </div>
      ) : <p className="text-[13px] italic text-muted-foreground">{t(isIdea ? "emptyIdea" : "emptyTask")}</p>)}
      {isIdea && connectionProblems(repositories).map(({ hostId, problem, count }) => (
        <div key={hostId} role="note" className={noticeClass}>
          <Warning>{t(`problems.${problem}`, { host: gitHost(hostId).name, count })}</Warning>
        </div>
      ))}
      {review?.needsAssignee && <div role="note" className={noticeClass}><Warning>{t("review.nobodyAssigned")}</Warning></div>}
      {review?.sections ? (
        <div className="space-y-[18px]">
          {review.sections.map((section) => (
            <SectionBlock key={section.other ? "other" : section.taskSet?.position ?? 0} section={section}>{inSection(section).map(repositoryCard)}</SectionBlock>
          ))}
        </div>
      ) : repositories.map(repositoryCard)}
      {canEdit && (
        <Button ref={addRef} type="button" variant="outline" size="sm" className="h-8 w-full gap-1.5 border-dashed border-border text-xs text-muted-foreground" onClick={(event) => open(event, { type: "add" })}>
          <Plus className="size-3.5" />{t("add")}
        </Button>
      )}
      {(dialog?.type === "add" || dialog?.type === "edit") && (
        <RecordDialog ideaUuid={targetUuid} editing={dialog.type === "edit" ? dialog : null} onClose={close} onClosed={returnFocus} onSaved={saved} />
      )}
      {(dialog?.type === "remove" || dialog?.type === "removeRepository") && (
        <RemoveDialog ideaUuid={targetUuid} repository={dialog.repository} record={dialog.type === "remove" ? dialog.record : null} onClose={close} onClosed={returnFocus}
          onRemoved={() => {
            // The button that opened the question goes away with the record.
            openerRef.current = addRef.current;
            saved();
          }} />
      )}
    </div>
  );
}
