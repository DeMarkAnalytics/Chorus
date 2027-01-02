"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Ban, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clientLogger } from "@/lib/logger-client";
import { BLOCKED_OUTLINE, BLOCKED_SURFACE, BLOCKED_TEXT, type PullRequestRefusal, type TaskBlock, type TaskBlockPullRequest, type TaskBlockRefusal } from "@/lib/task-block";
import { setTaskBlockAction } from "./[taskUuid]/actions";
import { TaskBlockFacts } from "./task-block-facts";
import { TaskBlockForm, type TaskBlockInput } from "./task-block-form";

const isPullRequestRefusal = (reason: TaskBlockRefusal): reason is PullRequestRefusal =>
  reason === "not_a_pull_request" || reason === "not_watched" || reason === "no_access" || reason === "already_merged";

/** What happens next with the pull request that the task waits for. */
function PullRequestOutlook({ pullRequest: { status, problem, host, waitsForReport } }: { pullRequest: TaskBlockPullRequest }) {
  const t = useTranslations("tasks.block");
  const watch = useTranslations("branches.watch.reason");
  // The other problems pass by themselves, and the next read says more.
  const lasting = waitsForReport ? t("unblocksOnReport", { host })
    : problem === "not_connected" || problem === "no_access" ? t(problem === "no_access" ? "no_access" : "not_watched", { host })
    : problem === "auth" || problem === "token_unreadable" ? watch("token_refused", { host }) : null;
  if (status !== "closed") return <p className="mt-2 text-xs leading-[18px] text-muted-foreground">{lasting ?? t("unblocksOnMerge")}</p>;
  return (
    <div className="mt-2.5 flex items-start gap-2 border-t border-[#B33C00] pt-2.5 text-xs leading-[18px] text-foreground dark:border-[#F0A050]">
      <TriangleAlert className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${BLOCKED_TEXT}`} aria-hidden />
      <div className="min-w-0">
        <p className="font-semibold">{t("pullRequestClosed")}</p>
        <p>{t("pullRequestClosedNext")}</p>
      </div>
    </div>
  );
}

/** The manual block of a task in its panel: the flag, and the controls to set, change and clear it. */
export function TaskBlockSection({ taskUuid, block, canEdit, onChange }: {
  taskUuid: string;
  block: TaskBlock | null;
  canEdit: boolean;
  /** The block as the server saved it, or null once it is cleared. */
  onChange: (block: TaskBlock | null) => void;
}) {
  const t = useTranslations();
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ reason: PullRequestRefusal; host: string } | null>(null);

  // Saving replaces the whole flag, so a form that started from an older one warns first. What a pull request shows changes by itself.
  const blockKey = JSON.stringify(block && { ...block, pullRequest: block.pullRequest?.url });
  const [formKey, setFormKey] = useState(blockKey);
  // Closing the form or clearing the flag can remove the focused button. The one in its place then takes the focus.
  const actionRef = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (formOpen || !moveFocus.current) return;
    moveFocus.current = false;
    if (document.activeElement === document.body) actionRef.current?.focus();
  }, [formOpen, blockKey]);

  const clearErrors = () => {
    setError(null);
    setRefused(null);
  };
  const openForm = () => {
    clearErrors();
    setFormKey(blockKey);
    setFormOpen(true);
  };
  const closeForm = () => {
    moveFocus.current = true;
    clearErrors();
    setFormOpen(false);
  };

  const save = async (input: TaskBlockInput | null) => {
    if (input && formKey !== blockKey) {
      setFormKey(blockKey);
      setError(t("tasks.block.changedMeanwhile"));
      return;
    }
    setSaving(true);
    clearErrors();
    try {
      const result = await setTaskBlockAction(taskUuid, input);
      if (!result.success) {
        if (result.reason && isPullRequestRefusal(result.reason)) setRefused({ reason: result.reason, host: result.host ?? "" });
        else setError(result.reason ? t(`tasks.block.${result.reason}`) : t("common.genericError"));
        return;
      }
      closeForm();
      onChange(result.data);
    } catch (failure) {
      clientLogger.error("Failed to save the task block:", failure);
      setError(t("common.genericError"));
    } finally {
      setSaving(false);
    }
  };

  const editing = canEdit && formOpen;
  if (!block && !canEdit) return null;

  if (!block && !editing) {
    return (
      <div className="mt-5">
        <Button ref={actionRef} variant="outline" size="sm" className="h-8 gap-1.5 border-border text-xs text-foreground" onClick={openForm}>
          <Ban className="h-3.5 w-3.5 text-muted-foreground" />
          {t("tasks.block.mark")}
        </Button>
      </div>
    );
  }

  const title = t(block ? "tasks.block.title" : "tasks.block.mark");
  return (
    <section className="mt-5" aria-label={title}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </h3>
        {block && canEdit && !editing && (
          <div className="flex shrink-0 gap-2">
            <Button ref={actionRef} variant="outline" size="sm" className="h-7 border-border px-2.5 text-xs text-foreground" disabled={saving} onClick={openForm}>
              {t("tasks.block.change")}
            </Button>
            <Button variant="outline" size="sm" className="h-7 border-border px-2.5 text-xs text-foreground" disabled={saving} onClick={() => save(null)}>
              {t("tasks.block.unblock")}
            </Button>
          </div>
        )}
      </div>
      {error && (
        <div role="alert" className="mt-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">{error}</div>
      )}
      {editing ? (
        <TaskBlockForm
          taskUuid={taskUuid}
          block={block}
          saving={saving}
          refused={refused}
          onPullRequestChange={() => setRefused(null)}
          onSave={save}
          onCancel={closeForm}
        />
      ) : block && (
        <div className={`mt-2 rounded-lg p-3 ${BLOCKED_OUTLINE} ${BLOCKED_SURFACE}`}>
          <div className="flex items-start gap-2">
            <Ban className={`mt-[3px] h-3.5 w-3.5 shrink-0 ${BLOCKED_TEXT}`} aria-hidden />
            <p className="min-w-0 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground">{block.reason}</p>
          </div>
          <TaskBlockFacts block={block} showOrigin />
          {block.pullRequest && <PullRequestOutlook pullRequest={block.pullRequest} />}
        </div>
      )}
    </section>
  );
}
