"use client";

// Designs panel body for the proposal and document detail pages (rendered inside the page's own Card).
// Reads and writes go through /api/design/*, which enforce the permissions; `canWrite` only hides actions that would be refused.

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { designApi, type DesignLinkDto, type DesignTargetRef, type ProviderView } from "./api";
import { DesignLinkCard } from "./design-link-card";
import { LinkDesignDialog } from "./link-design-dialog";
import { TokenPrompt } from "./token-prompt";
import { useDesignErrorText } from "./use-design-error";

interface DesignsPanelProps extends DesignTargetRef {
  canWrite: boolean;
}

export function DesignsPanel({ proposalUuid, documentUuid, canWrite }: DesignsPanelProps) {
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [links, setLinks] = useState<DesignLinkDto[] | null>(null);
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [loadError, setLoadError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);

  const target: DesignTargetRef = proposalUuid ? { proposalUuid } : { documentUuid };

  // Keeps the current list on screen while reloading, so a refresh does not flash the panel empty.
  const load = useCallback(async () => {
    try {
      const nextLinks = await designApi.listLinks({ proposalUuid, documentUuid });
      setLinks(nextLinks);
      setLoadError("");
    } catch (error) {
      setLoadError(errorText(error));
    }
    // errorText is recreated on each render and does not change the load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposalUuid, documentUuid]);

  useEffect(() => {
    void load();
    // Provider names and credential status are secondary: a failure here leaves raw provider ids and no token prompt.
    designApi.listProviders().then(setProviders, () => setProviders([]));
  }, [load]);

  const enabled = providers.filter((p) => p.enabled);
  const namesById = new Map(providers.map((p) => [p.id, p.displayName]));
  const usedProviderIds = new Set((links ?? []).map((l) => l.providerId));
  const relevant = usedProviderIds.size ? enabled.filter((p) => usedProviderIds.has(p.id)) : enabled;
  const needsToken = canWrite && relevant.some((p) => !p.credential.linked);

  if (links === null && !loadError) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {t("loading")}
      </div>
    );
  }

  if (links === null) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">{loadError}</p>
        <Button type="button" size="xs" variant="outline" onClick={() => void load()}>{t("retry")}</Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {loadError && <p role="alert" className="text-xs text-destructive">{loadError}</p>}
      {needsToken && <TokenPrompt />}

      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">{canWrite ? t("empty") : t("emptyReadOnly")}</p>
      ) : (
        <ul className="space-y-5">
          {links.map((link) => (
            <DesignLinkCard key={link.uuid} link={link} providerName={namesById.get(link.providerId) ?? link.providerId} canWrite={canWrite} onChanged={load} />
          ))}
        </ul>
      )}

      {canWrite && (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => setDialogOpen(true)}>
            <Plus />
            {t("linkDesign")}
          </Button>
          <LinkDesignDialog open={dialogOpen} onOpenChange={setDialogOpen} target={target} providers={enabled} onLinked={load} />
        </>
      )}
    </div>
  );
}
