"use client";

// "Set" on the task panel: the task's set, what it waits for, and the menu that moves a task that hasn't started.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowUpRight, ChevronDown, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChorusLink } from "@/components/chorus-link";
import { useCanEditProject } from "@/contexts/project-access-context";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { useCombinedCalls } from "@/hooks/use-combined-calls";
import { useReplyOrder } from "@/hooks/use-reply-order";
import { authFetch } from "@/lib/auth-client";
import { ideaSetsPath } from "@/lib/idea-panel-tab";
import { cn } from "@/lib/utils";
import type { BrokenOrder, TaskSetOfTask } from "@/services/task-set-view.service";
import { AwaitedList, SetCard, useAwaitedCount } from "./set-parts";

const RELOAD_MS = 60_000;
// Events within this time become one read: each read works out every set of the proposal.
const COMBINE_MS = 1_000;

type Refusal =
  | { key: "dependent" | "dependency"; title: string; position: number }
  | { key: "empty" | "merged"; position: number }
  | { key: "order" | "started" | "forbidden" | "failed" };

/** Why a move was refused, from the route's error. */
function refusalOf(status: number | undefined, error: { code?: string; details?: { position?: number; breaks?: BrokenOrder[] } } | undefined): Refusal {
  const position = error?.details?.position;
  switch (error?.code) {
    case "TASK_SET_ORDER": {
      const first = error.details?.breaks?.[0];
      return first?.title && first.position !== null ? { key: first.kind, title: first.title, position: first.position } : { key: "order" };
    }
    case "TASK_STARTED": return { key: "started" };
    case "TASK_SET_EMPTY": return typeof position === "number" ? { key: "empty", position } : { key: "failed" };
    case "TASK_SET_MERGED": return typeof position === "number" ? { key: "merged", position } : { key: "failed" };
    default: return { key: status === 403 ? "forbidden" : "failed" };
  }
}

interface TaskSetSectionProps {
  taskUuid: string;
  className?: string;
  /** The heading. It is shown with the set, so a task without a set shows nothing new. */
  children: ReactNode;
}

/** The set of a task. Renders nothing while it loads and for a task without a set. */
export function TaskSetSection(props: TaskSetSectionProps) {
  return <Section key={props.taskUuid} {...props} />;
}

function Section({ taskUuid, className, children }: TaskSetSectionProps) {
  const t = useTranslations("taskSets");
  const canEdit = useCanEditProject();
  const countOf = useAwaitedCount();
  const [taskSet, setTaskSet] = useState<TaskSetOfTask | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [moving, setMoving] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const order = useReplyOrder(taskUuid);
  const load = useCallback(async () => {
    const mine = order.start();
    const response = await authFetch(`/api/tasks/${taskUuid}/task-set`, { cache: "no-store" }).catch(() => null);
    const result = await response?.json().catch(() => null);
    if (!response?.ok || !result?.success) {
      if ((response?.status === 403 || response?.status === 404) && order.accept(mine)) setTaskSet(null);
      return;
    }
    if (order.accept(mine)) {
      setTaskSet(result.data.taskSet as TaskSetOfTask | null);
      setNow(Date.now());
    }
  }, [order, taskUuid]);

  useEffect(() => { void load(); }, [load]);
  // Another task finishing, a pull request of the idea merging and a person letting the set start all change what this task waits for.
  // A busy board sends many of these, so the read comes once, shortly after the first of them, and shows the last change.
  const readSoon = useCombinedCalls(() => { void load(); }, COMBINE_MS);
  useRealtimeEntityTypeEvent(["task", "idea"], readSoon);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void load();
    }, RELOAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!taskSet) return null;
  const { set, sets, idea, hasStarted, waits } = taskSet;

  const move = async (target: TaskSetOfTask["sets"][number]) => {
    if (moving || target.uuid === set.uuid || target.isMerged) return;
    setMoving(true);
    setRefusal(null);
    const response = await authFetch(`/api/tasks/${taskUuid}/task-set`, {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ taskSetUuid: target.uuid }),
    }).catch(() => null);
    const result = await response?.json().catch(() => null);
    if (response?.ok && result?.success) toast.success(t("task.moved", { position: target.position, title: target.title }));
    else setRefusal(refusalOf(response?.status, result?.error));
    order.outdateRunning();
    await load();
    setMoving(false);
  };

  const canMove = canEdit && !hasStarted && sets.length > 1;
  const heading = waits ? t("task.waitsFor", { position: set.position, items: countOf(set.waitingFor) }) : "";
  return (
    <section className={className} data-testid="task-set-section">
      {children}
      {refusal && (
        <p role="alert" className="mb-2 flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-[13px] leading-5 text-destructive dark:text-[#F28B8B]">
          <CircleAlert aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
          <span className="min-w-0 wrap-anywhere">{t(`task.refused.${refusal.key}`, { title: "", position: 0, ...refusal })}</span>
        </p>
      )}
      <SetCard set={set}>
        {waits && (
          <>
            <p className="text-xs font-medium leading-[18px] text-foreground">{heading}</p>
            <AwaitedList waitingFor={set.waitingFor} position={set.position} now={now} label={heading} />
          </>
        )}
        {canEdit && hasStarted && sets.length > 1 && <p className="text-xs leading-[18px] text-muted-foreground">{t("task.started")}</p>}
        {(idea || canMove) && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-1">
            {idea ? (
              <ChorusLink href={ideaSetsPath(`/projects/${idea.projectUuid}`, idea.uuid)}
                className="flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline">
                {t("task.seeOnIdea")}<ArrowUpRight aria-hidden="true" className="size-3" />
              </ChorusLink>
            ) : <span />}
            {canMove && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  {/* Not `disabled` while it moves: the menu gives the focus back to this button when it closes. */}
                  <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 bg-transparent text-xs" aria-busy={moving || undefined}>
                    <ChevronDown aria-hidden="true" className="size-3.5" />{t("task.move")}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[min(18rem,calc(100vw-2rem))]">
                  <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t("task.moveTo")}</DropdownMenuLabel>
                  {sets.map((target) => {
                    const isCurrent = target.uuid === set.uuid;
                    return (
                      <DropdownMenuCheckboxItem key={target.uuid} checked={isCurrent}
                        // Not `disabled`: the keyboard must still reach the set, to read why a task can't move there.
                        aria-disabled={target.isMerged || undefined}
                        className={cn("items-start text-[13px]", isCurrent && "bg-secondary", target.isMerged && "cursor-default")}
                        onSelect={(event) => {
                          if (target.isMerged) event.preventDefault();
                          else void move(target);
                        }}>
                        <span className="min-w-0 wrap-anywhere">
                          <span className={cn("block", target.isMerged && "text-muted-foreground/70")}>{t("task.option", { position: target.position, title: target.title })}</span>
                          {target.isMerged && <span className="block text-xs leading-[18px] text-muted-foreground">{t("task.merged")}</span>}
                        </span>
                      </DropdownMenuCheckboxItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </SetCard>
    </section>
  );
}
