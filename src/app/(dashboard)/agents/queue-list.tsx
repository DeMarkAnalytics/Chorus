"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Clock, Lock } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { AssigneeInstanceLine } from "@/components/agent-presence/assignee-instance-line";
import { Badge } from "@/components/ui/badge";
import { BLOCKED_OUTLINE, BLOCKED_SURFACE, BLOCKED_TEXT } from "@/lib/task-block";
import { taskHref } from "@/lib/item-hrefs";
import type { AgentQueue, InProgressEntry, NextUpEntry, QueueEntry } from "@/services/agent-queue.service";

import { QueueBlockers } from "./queue-blockers";
import { QueueLink, QueuePriority, QueueShowMore } from "./queue-parts";

const VISIBLE_NEXT_UP = 5;

function QueueText({ children }: { children: ReactNode }) {
  return <p className="py-1.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{children}</p>;
}

function QueueGroup({ title, count, shown, total, children }: {
  title: string;
  count?: string;
  /** Entries the queue returned, which can be fewer than `total`. */
  shown: number;
  total: number;
  children: ReactNode;
}) {
  const t = useTranslations("agentQueue");
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-0.5 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-2">
        <h2 id={headingId} className="text-sm font-semibold">{title}</h2>
        {count && <p className="text-xs text-muted-foreground">{count}</p>}
      </div>
      {children}
      {total > shown && <p className="pt-1.5 text-xs text-muted-foreground">{t("onlyFirst", { shown, total })}</p>}
    </section>
  );
}

function QueueTask({ entry, number, blocked = entry.blockers.some((blocker) => blocker.kind === "manual_block"), workedOnBy = [], viewerUuid, ref }: {
  entry: QueueEntry;
  number?: number;
  blocked?: boolean;
  workedOnBy?: InProgressEntry["workedOnBy"];
  viewerUuid?: string;
  ref?: Ref<HTMLLIElement>;
}) {
  const t = useTranslations("agentQueue");
  const dashboard = useTranslations("agentsDashboard");
  const format = useFormatter();

  return (
    <li
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="flex gap-3 border-t border-border/60 py-2.5 text-sm first:border-t-0 focus-visible:outline-2 focus-visible:outline-ring"
    >
      {number !== undefined && (
        <span className="flex w-5 shrink-0 justify-end tabular-nums text-muted-foreground">{number}</span>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        {entry.title === null ? (
          <p className="text-muted-foreground">{dashboard("privateTask")}</p>
        ) : (
          <QueueLink
            className="block w-fit max-w-full"
            href={taskHref(entry.projectUuid, entry.taskUuid)}
          >
            {entry.title}
          </QueueLink>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <QueuePriority priority={entry.priority} />
          {entry.queued && <Badge variant="secondary"><Clock aria-hidden="true" />{t("queued")}</Badge>}
          {blocked && (
            <Badge className={`${BLOCKED_OUTLINE} ${BLOCKED_SURFACE} ${BLOCKED_TEXT}`}>
              <Lock aria-hidden="true" />{t("blocked")}
            </Badge>
          )}
          {entry.projectName !== null && <span className="min-w-0 [overflow-wrap:anywhere]">{entry.projectName}</span>}
          {entry.pinnedTo && (
            <AssigneeInstanceLine {...entry.pinnedTo} className="max-w-full flex-wrap [&>span]:max-w-full" />
          )}
          {workedOnBy.length > 0 && (
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {t("workedOnBy", { names: format.list(workedOnBy.map((agent) => agent.name)) })}
            </span>
          )}
        </div>
        <QueueBlockers entry={entry} viewerUuid={viewerUuid} />
      </div>
    </li>
  );
}

function NextUp({ entries, viewerUuid }: { entries: NextUpEntry[]; viewerUuid?: string }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const firstOpened = useRef<HTMLLIElement>(null);
  const more = entries.length - VISIBLE_NEXT_UP;

  useEffect(() => {
    if (open) firstOpened.current?.focus();
  }, [open]);

  return (
    <>
      <ol id={listId}>
        {(open ? entries : entries.slice(0, VISIBLE_NEXT_UP)).map((entry, index) => (
          <QueueTask
            key={entry.taskUuid}
            ref={index === VISIBLE_NEXT_UP ? firstOpened : undefined}
            entry={entry}
            number={index + 1}
            blocked={!entry.ready}
            viewerUuid={viewerUuid}
          />
        ))}
      </ol>
      {more > 0 && (
        <div className="pl-8 pt-1.5">
          <QueueShowMore open={open} count={more} controls={listId} onClick={() => setOpen(!open)} />
        </div>
      )}
    </>
  );
}

type QueueListData = Pick<AgentQueue, "now" | "inProgress" | "nextUp"> & {
  agent: Pick<AgentQueue["agent"], "name">;
  totals: Pick<AgentQueue["totals"], "now" | "inProgress" | "nextUp">;
};

/** One agent's queue, in the order the queue service gives. Null means that it couldn't be read. */
export function QueueList({ queue, viewerUuid }: { queue: QueueListData | null; viewerUuid?: string }) {
  const t = useTranslations("agentQueue");
  if (!queue) return <QueueText>{t("readFailed")}</QueueText>;

  const { agent, now, inProgress, nextUp, totals } = queue;
  if (!now.length && !inProgress.length && !nextUp.length) return <QueueText>{t("empty", { name: agent.name })}</QueueText>;
  const blocked = nextUp.filter((entry) => !entry.ready).length;

  return (
    <div className="space-y-4">
      <QueueGroup title={t("now")} count={now.length ? t("tasks", { count: totals.now }) : undefined} shown={now.length} total={totals.now}>
        {now.length ? (
          <ul>{now.map((entry) => <QueueTask key={entry.taskUuid} entry={entry} viewerUuid={viewerUuid} />)}</ul>
        ) : <QueueText>{t("nowEmpty", { name: agent.name })}</QueueText>}
      </QueueGroup>
      {inProgress.length > 0 && (
        <QueueGroup title={t("inProgress")} count={t("tasks", { count: totals.inProgress })} shown={inProgress.length} total={totals.inProgress}>
          <ul>{inProgress.map((entry) => <QueueTask key={entry.taskUuid} entry={entry} viewerUuid={viewerUuid} workedOnBy={entry.workedOnBy} />)}</ul>
        </QueueGroup>
      )}
      <QueueGroup
        title={t("nextUp")}
        count={nextUp.length ? t(blocked ? "waitingBlocked" : "waiting", { count: totals.nextUp, blocked }) : undefined}
        shown={nextUp.length}
        total={totals.nextUp}
      >
        {nextUp.length ? <NextUp entries={nextUp} viewerUuid={viewerUuid} /> : <QueueText>{t("nextUpEmpty")}</QueueText>}
      </QueueGroup>
    </div>
  );
}
