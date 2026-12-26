"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Bot, CircleCheck, CircleDashed, ExternalLink, GitBranch, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, ListChecks, Pencil, Plus,
  Trash2, TriangleAlert, User, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCanEditProject } from "@/contexts/project-access-context";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { useReplyOrder } from "@/hooks/use-reply-order";
import { authFetch } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import type { BranchView, IdeaRepositoryView, RepositoryRef } from "@/services/idea-branches/view.service";
import { CopyBranchButton } from "./copy-branch-button";
import { gitHost } from "./git-hosts";
import { RecordDialog, RemoveDialog } from "./record-dialogs";

export type RecordView = BranchView & { tasks?: IdeaRepositoryView["branches"][number]["tasks"] };
type RepositoryView = RepositoryRef & { branches: RecordView[] };
type Problem = NonNullable<BranchView["status"]["problem"]>;
type OpenDialog = { type: "add" } | { type: "edit" | "remove"; repository: RepositoryRef; record: RecordView } | { type: "removeRepository"; repository: RepositoryRef };

const STATUS: Record<PullRequestStatus, { icon: LucideIcon; className: string }> = {
  draft: { icon: GitPullRequestDraft, className: "bg-[#F1EFEA] text-[#57534E] dark:bg-[#37322F] dark:text-[#D6CFC7]" },
  open: { icon: GitPullRequest, className: "bg-blue-100 text-blue-700 dark:bg-[#1B3552] dark:text-[#5AA9F0]" },
  approved: { icon: CircleCheck, className: "bg-green-100 text-green-700 dark:bg-[#14281A] dark:text-[#6FD19A]" },
  merged: { icon: GitMerge, className: "bg-purple-100 text-purple-700 dark:bg-[#2B1F3D] dark:text-[#C4A1F5]" },
  closed: { icon: GitPullRequestClosed, className: "bg-red-100 text-red-700 dark:bg-[#3A1A1A] dark:text-[#F28B8B]" },
};
// Problems of the whole connection, most important first. They are said once, above the repositories.
const CONNECTION_PROBLEMS: Problem[] = ["not_connected", "auth", "rate_limited"];
const ROW_PROBLEMS: Problem[] = ["timeout", "upstream"];

const RELOAD_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const badgeClass = "h-[19px] rounded-full px-2 py-0 text-[11px]";
const warningText = "text-xs leading-[18px] text-amber-800 dark:text-[#F2C26B]";
const iconButton = "size-6 text-muted-foreground";
const trashIcon = "size-3.5 text-destructive dark:text-[#F28B8B]";

function Warning({ children, className }: { children: string; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2", warningText, className)}>
      <TriangleAlert aria-hidden="true" className="mt-[3px] size-3 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

function SourceLine({ record: { status }, hostId, now }: { record: RecordView; hostId: string; now: number }) {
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

interface RecordRowProps {
  record: RecordView;
  hostId: string;
  /** Marks a record in use, where a repository has several records. */
  showCurrent: boolean;
  now: number;
  onEdit?: (event: MouseEvent<HTMLElement>) => void;
  onRemove?: (event: MouseEvent<HTMLElement>) => void;
}

function RecordRow({ record, hostId, showCurrent, now, onEdit, onRemove }: RecordRowProps) {
  const t = useTranslations("branches");
  const { branch, pullRequest, status, finished, tasks } = record;
  const shown = status.status && STATUS[status.status];
  const name = pullRequest ? t("pullRequestName", { number: String(pullRequest.number) }) : branch;
  const problem = status.problem && ROW_PROBLEMS.includes(status.problem) ? status.problem : null;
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
        {shown ? (
          <Badge className={cn(badgeClass, "border-0", shown.className)}><shown.icon aria-hidden="true" />{t(`status.${status.status!}`)}</Badge>
        ) : !pullRequest && (
          <Badge variant="outline" className={cn(badgeClass, "border-dashed text-muted-foreground")}><CircleDashed aria-hidden="true" />{t("noPullRequest")}</Badge>
        )}
        {pullRequest && (pullRequest.url ? (
          <a href={pullRequest.url} target="_blank" rel="noopener noreferrer"
            className={cn("flex items-center gap-1 text-xs font-medium hover:underline", finished ? "text-muted-foreground" : "text-primary")}>
            {name}<ExternalLink aria-hidden="true" className="size-3" />
          </a>
        ) : <span className="text-xs font-medium text-muted-foreground">{name}</span>)}
        {showCurrent && !finished && <Badge variant="outline" className={cn(badgeClass, "text-foreground")}>{t("current")}</Badge>}
      </div>
      <SourceLine record={record} hostId={hostId} now={now} />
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

const withPullRequest = (repositories: RepositoryView[]) => repositories.flatMap(({ branches }) => branches).filter(({ pullRequest }) => pullRequest);

/** One sentence for each host that can't be read at all. */
function connectionProblems(repositories: RepositoryView[]) {
  return [...new Set(repositories.map(({ hostId }) => hostId))].flatMap((hostId) => {
    const records = withPullRequest(repositories.filter((repository) => repository.hostId === hostId));
    const problem = CONNECTION_PROBLEMS.find((code) => records.some(({ status }) => status.problem === code));
    return problem ? [{ hostId, problem, count: records.length }] : [];
  });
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
      {connectionProblems(repositories).map(({ hostId, problem, count }) => (
        <div key={hostId} role="note" className="rounded-lg border border-[#F3D98B] bg-amber-100 px-3 py-[9px] dark:border-[#5A4216] dark:bg-[#2E2310]">
          <Warning>{t(`problems.${problem}`, { host: gitHost(hostId).name, count })}</Warning>
        </div>
      ))}
      {repositories.map((repository) => {
        const { uuid, hostId, repo, url, branches } = repository;
        const { name: host, icon: HostIcon } = gitHost(hostId);
        const records = withPullRequest([repository]);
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
            {records.some(({ status }) => status.problem === "no_access") && <Warning className="px-3 pb-2.5">{t("problems.no_access", { host, count: records.length })}</Warning>}
            {branches.length ? (
              <ul>
                {branches.map((record) => (
                  <RecordRow key={record.uuid} record={record} hostId={hostId} showCurrent={branches.length > 1} now={now}
                    {...(canEdit && {
                      onEdit: (event) => open(event, { type: "edit", repository, record }),
                      onRemove: (event) => open(event, { type: "remove", repository, record }),
                    })} />
                ))}
              </ul>
            ) : <p className="border-t border-border px-3 py-2.5 text-xs italic leading-[17px] text-muted-foreground">{t("noBranch")}</p>}
          </section>
        );
      })}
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
