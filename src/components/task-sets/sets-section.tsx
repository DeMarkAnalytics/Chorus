"use client";

// "Sets" on an idea's page: the sets of its tasks in order, their state as the server gives it, and what a waiting set waits for.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ListChecks, Play, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCanEditProject } from "@/contexts/project-access-context";
import { useRealtimeEntityEvent, useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { useCombinedCalls } from "@/hooks/use-combined-calls";
import { useReplyOrder } from "@/hooks/use-reply-order";
import { authFetch } from "@/lib/auth-client";
import { SETS_ANCHOR } from "@/lib/idea-panel-tab";
import { cn } from "@/lib/utils";
import type { IdeaTaskSets, TaskSetView } from "@/services/task-set-view.service";
import { AllowSetDialog } from "./allow-set-dialog";
import { AwaitedList, SetCard, useAwaitedCount } from "./set-parts";

const RELOAD_MS = 60_000;
// Events within this time become one read: each read works out every set of the proposal.
const COMBINE_MS = 1_000;

interface SetsSectionProps {
  ideaUuid: string;
  className?: string;
  /** Raise it to bring the section into view again: a link about the sets arrived while the page already shows this idea. */
  bring?: number;
  /** Told how many sets the idea has, after each load. */
  onLoaded?: (loaded: { ideaUuid: string; count: number }) => void;
  /** The heading. It is shown with the sets, so an idea without sets shows nothing new. */
  children: ReactNode;
}

/** The sets of an idea's tasks. Renders nothing while it loads and for an idea without sets. */
export function SetsSection(props: SetsSectionProps) {
  return <Section key={props.ideaUuid} {...props} />;
}

function Section({ ideaUuid, className, bring = 0, onLoaded, children }: SetsSectionProps) {
  const canEdit = useCanEditProject();
  const [sets, setSets] = useState<TaskSetView[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [allowing, setAllowing] = useState<string | null>(null);
  // Gets the focus back when the dialog closes.
  const openerRef = useRef<HTMLElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  // The set was let through: its button goes away with the next load, so the focus must not go back to it.
  const allowedRef = useRef(false);

  const onLoadedRef = useRef(onLoaded);
  useEffect(() => { onLoadedRef.current = onLoaded; });

  const order = useReplyOrder(ideaUuid);
  const load = useCallback(async () => {
    const mine = order.start();
    const response = await authFetch(`/api/ideas/${ideaUuid}/task-sets`, { cache: "no-store" }).catch(() => null);
    const result = await response?.json().catch(() => null);
    if (!response?.ok || !result?.success) {
      // Gone, or no longer this person's to open. Any other failure keeps what is shown until the next reload.
      if ((response?.status === 403 || response?.status === 404) && order.accept(mine)) setSets([]);
      return;
    }
    if (order.accept(mine)) {
      const loaded = (result.data as IdeaTaskSets).sets;
      setSets(loaded);
      // A set that stopped waiting takes its dialog with it for good, also when it waits again later.
      setAllowing((current) => (loaded.some(({ uuid, state }) => uuid === current && state === "waiting") ? current : null));
      setNow(Date.now());
      onLoadedRef.current?.({ ideaUuid, count: loaded.length });
    }
  }, [order, ideaUuid]);

  useEffect(() => { void load(); }, [load]);
  // A branch record of the idea changed, a set was let through, or a task of any set changed its status or its set.
  // A busy board sends many of these, so the read comes once, shortly after the first of them, and shows the last change.
  const readSoon = useCombinedCalls(() => { void load(); }, COMBINE_MS);
  useRealtimeEntityEvent("idea", ideaUuid, readSoon);
  useRealtimeEntityTypeEvent("task", readSoon);
  // A status that the Git host is asked for again sends no event when nothing changed, so this keeps "3 h ago" right.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void load();
    }, RELOAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  // A link about the sets ends in "#sets". The section comes into view once, when its sets are first shown: the page above
  // it is long. Later it comes into view only when the page asks with `bring`, so a reload never moves the page under the reader.
  const hasSets = sets.length > 0;
  const broughtRef = useRef<number | null>(null);
  useEffect(() => {
    if (!hasSets || broughtRef.current === bring) return;
    const isFirst = broughtRef.current === null;
    broughtRef.current = bring;
    if (!isFirst || window.location.hash === SETS_ANCHOR) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [hasSets, bring]);

  if (!hasSets) return null;
  const allowed = sets.find(({ uuid, state }) => uuid === allowing && state === "waiting");
  const close = () => setAllowing(null);
  return (
    <section ref={sectionRef} id={SETS_ANCHOR.slice(1)} tabIndex={-1} className={cn("scroll-mt-4", className)} data-testid="task-sets-section">
      {children}
      <ol className="space-y-2.5">
        {sets.map((set) => (
          <li key={set.uuid}>
            <SetOfIdea set={set} now={now}
              {...(canEdit && { onAllow: (opener: HTMLElement) => { openerRef.current = opener; allowedRef.current = false; setAllowing(set.uuid); } })} />
          </li>
        ))}
      </ol>
      {allowed && (
        <AllowSetDialog set={allowed} now={now} onClose={close}
          // The button goes away with the wait, so the section takes the focus then.
          onClosed={() => {
            (!allowedRef.current && openerRef.current?.isConnected ? openerRef.current : sectionRef.current)?.focus();
            allowedRef.current = false;
          }}
          onAllowed={() => {
            allowedRef.current = true;
            order.outdateRunning();
            close();
            void load();
          }} />
      )}
    </section>
  );
}

function SetOfIdea({ set, now, onAllow }: { set: TaskSetView; now: number; onAllow?: (opener: HTMLElement) => void }) {
  const t = useTranslations("taskSets");
  const locale = useLocale();
  const countOf = useAwaitedCount();
  const waits = set.state === "waiting";
  const heading = waits ? t("waitsFor", { items: countOf(set.waitingFor) }) : "";
  return (
    <SetCard set={set}>
      <p className="flex items-center gap-1.5 text-[11px] leading-[17px] text-muted-foreground">
        <ListChecks aria-hidden="true" className="size-3 shrink-0" />
        {t("tasksDone", set.taskCount)}
      </p>
      {set.allowed && (
        <div className="space-y-1 rounded-md border border-border bg-card p-2.5">
          <p className="flex items-start gap-1.5 text-xs font-medium leading-[18px] text-foreground">
            <UserCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
              {set.allowed.by.name ? t("allowedBy", { name: set.allowed.by.name }) : t("allowedBySomeone")}
              {" · "}
              <time dateTime={set.allowed.at}>{new Date(set.allowed.at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</time>
            </span>
          </p>
          <p className="text-xs leading-[18px] text-foreground wrap-anywhere">
            <span className="text-muted-foreground">{t("reason")}</span> {set.allowed.reason}
          </p>
        </div>
      )}
      {set.earlierFinished && <p className="text-xs leading-[18px] text-foreground">{t("earlierFinished")}</p>}
      {waits && (
        <>
          <p className="text-xs font-medium leading-[18px] text-foreground">{heading}</p>
          <AwaitedList waitingFor={set.waitingFor} position={set.position} now={now} label={heading} />
          {onAllow && (
            <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 bg-transparent text-xs"
              onClick={(event) => onAllow(event.currentTarget)}>
              <Play aria-hidden="true" className="size-3.5" />{t("letStart")}
            </Button>
          )}
        </>
      )}
    </SetCard>
  );
}
