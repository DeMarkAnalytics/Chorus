"use client";

import { Fragment, useEffect, useId, useRef, useState, type Ref } from "react";
import { Bot, CircleStop, Clock, Globe, UserRound, WifiOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { AwaitedPullRequest } from "@/components/branches/record-parts";
import { Card, CardContent } from "@/components/ui/card";
import { itemHrefs, taskHref } from "@/lib/item-hrefs";
import { BLOCKED_TEXT } from "@/lib/task-block";
import type { BlockerActor, BlockerGroup, BlockerToClear } from "@/services/blockers-to-clear.service";
import { QueueLink, QueuePriority, QueueShowMore } from "./queue-parts";

const VISIBLE_ROWS = 5;
const columns = "@3xl:grid-cols-[minmax(0,4fr)_minmax(0,2.8fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.1fr)]";

function AgentNoteLine({ actor, named }: { actor: BlockerActor; named: boolean }) {
  const t = useTranslations("blockersToClear");
  const common = useTranslations("common");
  const format = useFormatter();
  const { note } = actor;
  if (!note) return null;
  const Icon = note.kind === "offline" ? WifiOff : note.kind === "limit" ? Clock : CircleStop;
  const date = note.kind === "offline" ? note.since : note.kind === "limit" ? note.until : note.at;
  const text = t(note.kind, { time: format.dateTime(new Date(date), { dateStyle: "medium", timeStyle: "short" }) });
  return (
    <p className={`flex items-start gap-1 text-xs font-medium ${BLOCKED_TEXT}`}>
      <Icon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      <span>{named ? t("namedNote", { name: actor.name || common("unknown"), note: text }) : text}</span>
    </p>
  );
}

function BlockerRow({ row, asOf, viewerUuid, focusRef }: {
  row: BlockerToClear; asOf: string; viewerUuid?: string; focusRef?: Ref<HTMLDivElement>;
}) {
  const t = useTranslations("blockersToClear");
  const queue = useTranslations("agentQueue.blockers");
  const common = useTranslations("common");
  const format = useFormatter();
  const since = new Date(row.since);
  const exact = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const minutes = Math.max(0, Math.floor((Date.parse(asOf) - since.getTime()) / 60_000));
  const unit = minutes >= 1440 ? "day" : minutes >= 60 ? "hour" : "minute";
  const elapsed = format.number(Math.floor(minutes / (unit === "day" ? 1440 : unit === "hour" ? 60 : 1)), { style: "unit", unit, unitDisplay: "long" });
  const item = row.item;
  const href = itemHrefs[item.type](item.projectUuid, item.uuid);
  const title = () => <strong className="font-semibold">{item.title}</strong>;
  const others = viewerUuid ? row.actors.filter((actor) => actor.type !== "user" || actor.uuid !== viewerUuid) : [];
  const subtitle = [row.until && queue("until", { time: exact(new Date(row.until)) }), row.setBy && queue("setBy", { name: row.setBy.name })]
    .filter(Boolean).join(queue("detailSeparator"));
  const open = row.kind === "questions" ? queue("openQuestions") : row.kind === "approval_request" ? queue("openRequest")
    : t(`open.${item.type}`);
  const action = ({
    questions: () => t.rich("answerQuestions", { title, count: row.questionCount ?? 0 }),
    approval_request: () => t.rich("answerRequest", { title }),
    mention: () => t.rich("reply", { title }),
    verification: () => t.rich("review", { title }),
    proposal_approval: () => t.rich("approve", { title }),
    task: () => t.rich("finish", { title }),
    manual_block: () => t("manual", { reason: row.reason ?? "" }),
  })[row.kind]?.() ?? title();

  return (
    <div role="row" ref={focusRef} tabIndex={focusRef ? -1 : undefined}
      className={`grid min-w-0 gap-y-1 border-t border-border/60 py-2.5 text-sm [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring @3xl:gap-x-3 ${columns}`}>
      <div role="cell" className="min-w-0 space-y-1">
        <p>{action}</p>
        {row.unassigned && <p className="text-xs text-muted-foreground">{t("noOwner")}</p>}
        {others.length > 0 && <p className="text-xs text-muted-foreground">{t("or", { names: format.list(others.map((a) => a.name || common("unknown"))) })}</p>}
        {row.pullRequest && <AwaitedPullRequest pullRequest={row.pullRequest} as="link" className="text-xs" />}
        {row.kind === "manual_block" && subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        {row.kind === "manual_block" && !row.holdsUp.some((task) => task.uuid === item.uuid) &&
          <p className="text-xs"><QueueLink href={href}>{item.title}</QueueLink></p>}
        {row.actors.map((actor) => <AgentNoteLine key={`${actor.type}:${actor.uuid}`} actor={actor} named={row.actors.length > 1} />)}
      </div>
      <div role="cell" className="min-w-0 text-xs @3xl:text-sm">
        {row.holdsUp.length > 0 ? (
          <>
            <span className="@3xl:hidden">{t("holdsUpMobile")} </span>
            {row.holdsUp.map((task, index) => (
              <Fragment key={task.uuid}>
                {index > 0 && <span className="@3xl:hidden">{t("separator")}</span>}
                <QueueLink className="@3xl:block" href={taskHref(task.projectUuid, task.uuid)}>{task.title}</QueueLink>
              </Fragment>
            ))}
          </>
        ) : <span className="text-muted-foreground">{t("holdsUpNone")}</span>}
      </div>
      <div role="presentation" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs @3xl:contents @3xl:text-sm">
        <div role="cell" className="order-2 text-muted-foreground @3xl:order-none @3xl:text-foreground">
          <time dateTime={row.since} title={exact(since)}>
            <span className="@3xl:hidden">{t("waitingFor", { elapsed })}</span>
            <span className="hidden @3xl:inline">{elapsed}</span>
          </time>
        </div>
        <div role="cell" className={row.highestPriority === null ? "hidden @3xl:block" : "order-1 @3xl:order-none"}>
          {row.highestPriority === null
            ? <span aria-label={t("noPriority")} className="text-muted-foreground">—</span>
            : <QueuePriority priority={row.highestPriority} />}
        </div>
        <div role="cell" className="order-3 @3xl:order-none @3xl:text-right">
          <QueueLink className="font-medium" href={href} aria-label={t("openNamed", { action: open, title: item.title })}>{open}</QueueLink>
        </div>
      </div>
    </div>
  );
}

export function BlockersToClear({ groups, agentName, asOf, viewerUuid }: {
  groups: BlockerGroup[] | null; agentName: string; asOf: string; viewerUuid: string;
}) {
  const t = useTranslations("blockersToClear");
  const common = useTranslations("common");
  const [open, setOpen] = useState(false);
  const headingId = useId();
  const listId = useId();
  const firstOpened = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) firstOpened.current?.focus();
  }, [open]);

  if (groups === null) return <p role="status" className="text-sm text-muted-foreground">{t("readFailed")}</p>;
  const total = groups.reduce((sum, group) => sum + group.blockers.length, 0);
  if (!total) return null;
  const limit = open ? total : VISIBLE_ROWS;
  let offset = 0;
  return (
    <Card className="@container min-w-0 py-4">
      <CardContent className="px-4">
        <section aria-labelledby={headingId} className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
          <header className="space-y-1">
            <h2 id={headingId} className="flex items-baseline gap-2 text-sm font-semibold">
              {t("heading")} <span className="text-xs font-normal text-muted-foreground">{total}</span>
            </h2>
            <p className="text-xs text-muted-foreground">{t("description", { name: agentName })}</p>
          </header>
          <div role="table" aria-labelledby={headingId} id={listId}>
            <div role="row" className={`hidden gap-x-3 pb-1.5 text-xs font-medium text-muted-foreground @3xl:grid ${columns}`}>
              <span role="columnheader">{t("blocker")}</span>
              <span role="columnheader">{t("holdsUp")}</span>
              <span role="columnheader">{t("waiting")}</span>
              <span role="columnheader">{t("highestPriority")}</span>
              <span role="columnheader" className="sr-only">{t("link")}</span>
            </div>
            {groups.map((group) => {
              const first = offset;
              offset += group.blockers.length;
              if (first >= limit) return null;
              const Icon = group.who === "outside" ? Globe : group.who === "agent" ? Bot : UserRound;
              const names = group.actors.map((actor) => actor.name || common("unknown")).join(t("separator"));
              const label = group.who === "people" || group.who === "agent" ? names : t(group.who);
              return (
                <div role="rowgroup" key={group.blockers[0].key}>
                  <div role="row">
                    <div role="rowheader" aria-colspan={5} className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1.5 text-xs font-semibold">
                      <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>{label}</span>
                      {group.who === "agent" && <span className="font-normal text-muted-foreground">{t("agent")}</span>}
                    </div>
                  </div>
                  {group.blockers.slice(0, limit - first).map((row, index) => (
                    <BlockerRow key={row.key} row={row} asOf={asOf} viewerUuid={group.who === "you" ? viewerUuid : undefined}
                      focusRef={first + index === VISIBLE_ROWS ? firstOpened : undefined} />
                  ))}
                </div>
              );
            })}
          </div>
          {total > VISIBLE_ROWS && <QueueShowMore controls={listId} count={total - VISIBLE_ROWS} open={open} onClick={() => setOpen(!open)} />}
        </section>
      </CardContent>
    </Card>
  );
}
