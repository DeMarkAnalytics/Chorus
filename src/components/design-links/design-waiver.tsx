"use client";

// "No design needed" in the proposal page's Designs section: the button with its dialog, and the notice a waived
// proposal shows to everyone. The page decides who may waive or undo; the API enforces it.

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleSlash, Loader2, Undo2 } from "lucide-react";
import { useRouter } from "@/hooks/use-progress-router";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { designApi, notifyProposalDesignChanged, type DesignApiError } from "./api";
import { useDesignErrorText } from "./use-design-error";

export interface DesignWaiverView {
  waivedBy: { name: string } | null;
  waivedAt: string;
  reason: string;
}

/**
 * The text for a failed waiver change. The API answers 400 when the proposal changed under the page (it is no
 * longer a draft, the waiver is already gone, or it no longer needs a design); trying again cannot work, so
 * that case says so in a toast, reloads the page and its checklist, and returns null.
 */
function useWaiverFailure() {
  const t = useTranslations("designLinks.waiver");
  const errorText = useDesignErrorText();
  const router = useRouter();
  return (failure: unknown): string | null => {
    if ((failure as DesignApiError | null)?.code !== "BAD_REQUEST") return errorText(failure);
    toast.error(t("stale"));
    notifyProposalDesignChanged();
    router.refresh();
    return null;
  };
}

/** Shown to everyone who can see the proposal. `canUndo`: a person who can approve, while the proposal is a draft. */
export function DesignWaiverNotice({ proposalUuid, waiver, canUndo }: { proposalUuid: string; waiver: DesignWaiverView; canUndo: boolean }) {
  const t = useTranslations("designLinks.waiver");
  const failureText = useWaiverFailure();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function undo() {
    setBusy(true);
    try {
      await designApi.removeWaiver(proposalUuid);
      toast.success(t("undone"));
      notifyProposalDesignChanged();
      router.refresh();
    } catch (failure) {
      const text = failureText(failure);
      if (text) toast.error(text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="design-waiver-notice" className="space-y-1.5 rounded-lg border border-border bg-secondary p-3">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
        <CircleSlash className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t("title")}
      </p>
      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">{waiver.reason}</p>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
          {waiver.waivedBy?.name ?? t("unknownPerson")} · <FormattedDateTime date={waiver.waivedAt} />
        </p>
        {canUndo && (
          <Button type="button" size="xs" variant="ghost" className="shrink-0" disabled={busy} onClick={() => void undo()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}
            {t("undo")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The button under "Link design" and its dialog. Render only for a person who can approve a draft that needs a design. */
export function NoDesignNeeded({ proposalUuid }: { proposalUuid: string }) {
  const t = useTranslations("designLinks.waiver");
  const tCommon = useTranslations("common");
  const failureText = useWaiverFailure();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      await designApi.waive(proposalUuid, reason.trim());
      setOpen(false);
      setReason("");
      toast.success(t("waived"));
      notifyProposalDesignChanged();
      router.refresh();
    } catch (failure) {
      const text = failureText(failure);
      if (text) setError(text);
      else setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border-t border-border pt-4">
      <Button type="button" size="sm" variant="outline" onClick={() => { setError(""); setOpen(true); }}>
        <CircleSlash aria-hidden />
        {t("title")}
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!saving) setOpen(next); }}>
        <DialogContent showCloseButton={!saving}>
          <form onSubmit={(event) => void submit(event)} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>{t("dialogDescription")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="design-waiver-reason">{t("reason")}</Label>
              <Textarea
                id="design-waiver-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t("reasonPlaceholder")}
                rows={3}
                maxLength={2000} // the API's limit
                required
                disabled={saving}
                aria-describedby="design-waiver-reason-hint"
                className="resize-none"
              />
              <p id="design-waiver-reason-hint" className="text-xs text-muted-foreground">{t("required")}</p>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={saving || !reason.trim()}>
                {saving && <Loader2 className="animate-spin" aria-hidden />}
                {t("confirm")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
