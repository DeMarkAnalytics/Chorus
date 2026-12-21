"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { designApi, type DesignTargetRef, type ProviderView } from "./api";
import { TokenPrompt } from "./token-prompt";
import { useDesignErrorText } from "./use-design-error";

interface LinkDesignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: DesignTargetRef;
  // Enabled providers only.
  providers: ProviderView[];
  // The provider list could not be loaded: say so instead of claiming none is enabled.
  providersFailed?: boolean;
  onLinked: () => unknown;
}

export function LinkDesignDialog({ open, onOpenChange, target, providers, providersFailed = false, onLinked }: LinkDesignDialogProps) {
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [providerId, setProviderId] = useState(providers[0]?.id ?? "");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<"link" | "create" | null>(null);
  const [error, setError] = useState("");

  const provider = providers.find((p) => p.id === providerId) ?? providers[0];

  async function submit(event: FormEvent, kind: "link" | "create") {
    event.preventDefault();
    const text = (kind === "link" ? url : title).trim();
    if (!provider || !text) return;
    setBusy(kind);
    setError("");
    try {
      await (kind === "link" ? designApi.link(target, provider.id, text) : designApi.create(target, provider.id, text));
      setUrl("");
      setTitle("");
      onOpenChange(false);
      await onLinked();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("linkDialogTitle")}</DialogTitle>
          <DialogDescription>{t("linkDialogDesc")}</DialogDescription>
        </DialogHeader>

        {!provider ? (
          <p className="text-sm text-muted-foreground">{t(providersFailed ? "providersFailed" : "noProviders")}</p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="design-provider">{t("provider")}</Label>
              <Select value={provider.id} onValueChange={setProviderId}>
                <SelectTrigger id="design-provider" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {providers.map((p) => <SelectItem key={p.id} value={p.id}>{p.displayName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {!provider.credential.linked && <TokenPrompt providerName={provider.displayName} />}

            <form onSubmit={(event) => void submit(event, "link")} className="space-y-1.5">
              <Label htmlFor="design-url">{t("urlOrId")}</Label>
              <div className="flex gap-2">
                <Input id="design-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t("urlPlaceholder")} maxLength={2048} />
                <Button type="submit" disabled={busy !== null || !url.trim()}>
                  {busy === "link" && <Loader2 className="animate-spin" />}
                  {t("link")}
                </Button>
              </div>
            </form>

            {provider.capabilities.create && (
              <form onSubmit={(event) => void submit(event, "create")} className="space-y-1.5 border-t border-border pt-4">
                <Label htmlFor="design-title">{t("newFileTitle")}</Label>
                <div className="flex gap-2">
                  <Input id="design-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("titlePlaceholder")} maxLength={200} />
                  <Button type="submit" variant="outline" disabled={busy !== null || !title.trim()}>
                    {busy === "create" && <Loader2 className="animate-spin" />}
                    {t("createFile")}
                  </Button>
                </div>
              </form>
            )}

            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
