"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clientLogger } from "@/lib/logger-client";
import type { TaskBlock } from "@/lib/task-block";
import { setTaskBlockAction } from "./[taskUuid]/actions";
import { BLOCKED_SURFACE, BLOCKED_TEXT, TaskBlockFacts } from "./task-block-facts";
import { TaskBlockForm, type TaskBlockInput } from "./task-block-form";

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

  const save = async (input: TaskBlockInput | null) => {
    setSaving(true);
    setError(null);
    try {
      const result = await setTaskBlockAction(taskUuid, input);
      if (!result.success) {
        setError(("error" in result && result.error) || t("common.genericError"));
        return;
      }
      setFormOpen(false);
      onChange("data" in result && result.data && "reason" in result.data ? result.data : null);
    } catch (failure) {
      clientLogger.error("Failed to save the task block:", failure);
      setError(t("common.genericError"));
    } finally {
      setSaving(false);
    }
  };

  const editing = canEdit && formOpen;
  if (!block && !canEdit) return null;

  const errorLine = error && (
    <div role="alert" className="mt-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">{error}</div>
  );

  if (!block && !editing) {
    return (
      <div className="mt-5">
        <Button variant="outline" size="sm" className="h-8 gap-1.5 border-border text-xs text-foreground" onClick={() => { setError(null); setFormOpen(true); }}>
          <Ban className="h-3.5 w-3.5 text-muted-foreground" />
          {t("tasks.block.mark")}
        </Button>
      </div>
    );
  }

  return (
    <section className="mt-5" aria-label={t(block ? "tasks.block.title" : "tasks.block.mark")}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t(block ? "tasks.block.title" : "tasks.block.mark")}
        </h3>
        {block && canEdit && !editing && (
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" className="h-7 border-border px-2.5 text-xs text-foreground" disabled={saving} onClick={() => { setError(null); setFormOpen(true); }}>
              {t("tasks.block.change")}
            </Button>
            <Button variant="outline" size="sm" className="h-7 border-border px-2.5 text-xs text-foreground" disabled={saving} onClick={() => save(null)}>
              {t("tasks.block.unblock")}
            </Button>
          </div>
        )}
      </div>
      {errorLine}
      {editing ? (
        <TaskBlockForm
          taskUuid={taskUuid}
          block={block}
          saving={saving}
          onSave={save}
          onCancel={() => { setError(null); setFormOpen(false); }}
        />
      ) : block && (
        <div className={`mt-2 rounded-lg p-3 ${BLOCKED_SURFACE}`}>
          <div className="flex items-start gap-2">
            <Ban className={`mt-[3px] h-3.5 w-3.5 shrink-0 ${BLOCKED_TEXT}`} aria-hidden />
            <p className="min-w-0 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground">{block.reason}</p>
          </div>
          <TaskBlockFacts block={block} showOrigin />
        </div>
      )}
    </section>
  );
}
