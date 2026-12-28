"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { allowSetToStartAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { cn } from "@/lib/utils";
import type { TaskSetView } from "@/services/task-set-view.service";
import { MAX_ALLOW_REASON } from "@/types/task-set";
import { AwaitedList, useAwaitedCount } from "./set-parts";

type Failure = "reasonRequired" | "notWaiting" | "forbidden" | "failed";
const FAILURE_OF: Record<string, Failure> = { CONFLICT: "notWaiting", FORBIDDEN: "forbidden", VALIDATION_ERROR: "reasonRequired" };
const errorText = "flex items-start gap-1.5 text-xs leading-[18px] text-destructive dark:text-[#F28B8B]";

interface AllowSetDialogProps {
  set: TaskSetView;
  now: number;
  onClose: () => void;
  /** The dialog is gone: put the focus back. */
  onClosed: () => void;
  onAllowed: () => void;
}

/** A person lets a waiting set start and says why. Mount it to open it. */
export function AllowSetDialog({ set, now, onClose, onClosed, onAllowed }: AllowSetDialogProps) {
  const t = useTranslations("taskSets");
  const tc = useTranslations("common");
  const countOf = useAwaitedCount();
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);
  const items = countOf(set.waitingFor);
  const reasonIsWrong = failure === "reasonRequired";

  async function submit(event: FormEvent) {
    event.preventDefault();
    // A dialog is a child of the panel for React, also when that panel is a form.
    event.stopPropagation();
    if (saving) return;
    if (!reason.trim()) {
      setFailure("reasonRequired");
      document.getElementById("allow-set-reason")?.focus();
      return;
    }
    setSaving(true);
    setFailure(null);
    const result = await allowSetToStartAction(set.uuid, reason.trim()).catch(() => null);
    if (result?.success) return onAllowed();
    setSaving(false);
    setFailure((result && "code" in result && result.code && FAILURE_OF[result.code]) || "failed");
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto bg-card sm:max-w-[480px]" onCloseAutoFocus={onClosed}>
        <DialogHeader>
          <DialogTitle>{t("allow.title")}</DialogTitle>
          <DialogDescription>{t("allow.description", { position: set.position, title: set.title, items })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {failure && !reasonIsWrong && (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-[13px] leading-5 text-destructive dark:text-[#F28B8B]">
              <CircleAlert aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
              <span className="min-w-0">{t(`allow.${failure}`)}</span>
            </p>
          )}
          <div className="space-y-2">
            <p id="allow-set-waits" className="text-[13px] font-medium text-foreground">{t("allow.waitsFor", { position: set.position })}</p>
            <AwaitedList waitingFor={set.waitingFor} position={set.position} now={now} label={t("allow.waitsFor", { position: set.position })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="allow-set-reason" className="text-[13px] font-medium text-foreground">{t("allow.reason")} *</Label>
            <Textarea id="allow-set-reason" value={reason} required rows={3} maxLength={MAX_ALLOW_REASON} placeholder={t("allow.reasonPlaceholder")}
              aria-invalid={reasonIsWrong} aria-describedby={cn(reasonIsWrong && "allow-set-reason-error", "allow-set-reason-help")}
              className="min-h-20 bg-card shadow-none dark:bg-card md:text-[13px]"
              onChange={(event) => { setReason(event.target.value); setFailure(null); }} />
            {reasonIsWrong && (
              <p id="allow-set-reason-error" role="alert" className={errorText}>
                <CircleAlert aria-hidden="true" className="mt-[3px] size-3 shrink-0" />{t("allow.reasonRequired")}
              </p>
            )}
            <div className="flex items-start justify-between gap-4 text-xs leading-[18px] text-muted-foreground">
              <p id="allow-set-reason-help" className="min-w-0">{t("allow.note")}</p>
              <p className="shrink-0 tabular-nums" aria-hidden="true">{t("allow.counter", { count: reason.length, max: MAX_ALLOW_REASON })}</p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{tc("cancel")}</Button>
            <Button type="submit" disabled={saving}>{saving ? tc("processing") : t("allow.confirm")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
