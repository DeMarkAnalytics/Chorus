"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { DesignAssetRef } from "@/services/design-plugins/provider";
import { designApi, type DesignLinkDto, type DesignTargetRef } from "./api";
import { useDesignErrorText } from "./use-design-error";

interface FramePickerProps {
  file: DesignLinkDto;
  target: DesignTargetRef;
  links: DesignLinkDto[];
  onClose: () => void;
  onLinked: () => unknown;
}

export function FramePicker({ file, target, links, onClose, onLinked }: FramePickerProps) {
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [frames, setFrames] = useState<DesignAssetRef[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const linked = new Set(links.filter((link) => link.providerId === file.providerId).map((link) => link.externalId).concat(added));

  useEffect(() => {
    let cancelled = false;
    designApi.listAssets(file.uuid).then(
      (assets) => { if (!cancelled) setFrames(assets.filter((asset) => asset.kind === "frame")); },
      (failure) => { if (!cancelled) setError(errorText(failure)); },
    );
    return () => { cancelled = true; };
  }, [file.uuid, errorText]);

  // Stop on the first failure, keeping the unfinished selections available for retry.
  async function submit() {
    setBusy(true);
    setError("");
    const completed: string[] = [];
    try {
      for (const id of selected) {
        await designApi.link(target, file.providerId, id);
        completed.push(id);
      }
      onClose();
    } catch (failure) {
      setError(errorText(failure));
      setAdded((ids) => [...ids, ...completed]);
      setSelected((ids) => ids.filter((id) => !completed.includes(id)));
    } finally {
      if (completed.length) await onLinked();
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("addFrames")}</DialogTitle>
          <DialogDescription>{t("framePickerDesc", { title: file.title || file.externalId })}</DialogDescription>
        </DialogHeader>
        {!frames && !error && <p role="status" className="text-sm text-muted-foreground">{t("loadingFrames")}</p>}
        {frames?.length === 0 && (
          // OpenPencil lists only the frames placed on a page or in a section, so an empty list can still hide designs.
          <p className="text-sm text-muted-foreground">{t(file.providerId === "openpencil" ? "noFramesOpenPencil" : "noFrames")}</p>
        )}
        {frames && frames.length > 0 && (
          <div className="max-h-[45dvh] divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
            {frames.map(({ externalId: id, title }) => {
              const existing = linked.has(id);
              return (
                <Label key={id} className="flex cursor-pointer items-center gap-3 px-3 py-3 hover:bg-muted has-disabled:cursor-default">
                  <Checkbox
                    aria-label={title || id}
                    checked={existing || selected.includes(id)}
                    disabled={existing || busy}
                    onCheckedChange={(checked) => setSelected((ids) => checked ? [...ids, id] : ids.filter((item) => item !== id))}
                  />
                  <span className="min-w-0 flex-1 wrap-anywhere">{title || id}</span>
                  {existing && <span className="text-xs font-normal text-muted-foreground">{t("alreadyLinked")}</span>}
                </Label>
              );
            })}
          </div>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t("cancel")}</Button>
          <Button type="button" disabled={busy || selected.length === 0} onClick={submit}>
            {busy && <Loader2 className="animate-spin" />}
            {t("linkSelected")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
