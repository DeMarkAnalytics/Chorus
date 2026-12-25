"use client";

// Designs panel body: inside the Designs section of the proposal page and the Designs card of the document page.
// Reads and writes go through /api/design/*, which enforce the permissions; `canWrite` only hides actions that would be refused.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { designApi, notifyProposalDesignChanged, type DesignLinkDto, type DesignTargetRef, type ProviderView } from "./api";
import { DesignLinkCard } from "./design-link-card";
import { FramePicker } from "./frame-picker";
import { LinkDesignDialog } from "./link-design-dialog";
import { TokenPrompt } from "./token-prompt";
import { useDesignErrorText } from "./use-design-error";

const canEmbed = (provider?: ProviderView) => !!provider?.enabled && !!provider.capabilities.embed && provider.capabilities.liveSession;

interface DesignsPanelProps extends DesignTargetRef {
  canWrite: boolean;
  /** Called with the number of links each time the list arrives, in the same update that draws it. Never after the panel is gone. */
  onLinksLoaded?: (count: number) => void;
  /** Called when a link or a snapshot was changed from this panel, before the list reloads. */
  onLinksChanged?: () => void;
  /** A new value makes the panel load its list again. The first value loads nothing extra. */
  reloadSignal?: number;
  /** The caller has closed the panel and shows it only until its closing animation ends. A closed panel loads no list, and its rows ask for no preview or session. */
  closed?: boolean;
}

export function DesignsPanel({ proposalUuid, documentUuid, canWrite, onLinksLoaded, onLinksChanged, reloadSignal, closed = false }: DesignsPanelProps) {
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [links, setLinks] = useState<DesignLinkDto[] | null>(null);
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [providersFailed, setProvidersFailed] = useState(false);
  const latestLoad = useRef(0);
  const [loadError, setLoadError] = useState("");
  const [frameFile, setFrameFile] = useState<DesignLinkDto | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Read through a ref, so a caller's new callbacks never reload the list.
  const callbacks = useRef({ onLinksLoaded, onLinksChanged });
  useEffect(() => { callbacks.current = { onLinksLoaded, onLinksChanged }; });
  // Once the panel is closed or gone it loads no list, and a list still on its way is dropped: it reports to nobody and draws no new row.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = closed;
    return () => { gone.current = true; };
  }, [closed]);

  const target: DesignTargetRef = { proposalUuid, documentUuid };

  // Keeps the current list on screen while reloading, so a refresh does not flash the panel empty.
  const load = useCallback(async () => {
    if (gone.current) return;
    const id = ++latestLoad.current;
    try {
      const nextLinks = await designApi.listLinks({ proposalUuid, documentUuid });
      if (gone.current || id !== latestLoad.current) return;
      setLinks(nextLinks);
      setLoadError("");
      callbacks.current.onLinksLoaded?.(nextLinks.length);
    } catch (error) {
      if (id === latestLoad.current) setLoadError(errorText(error));
    }
  }, [proposalUuid, documentUuid, errorText]);

  // A link or a snapshot changed: reload, and let the proposal's submission checklist check the design again.
  const reloadAfterChange = useCallback(async () => {
    if (proposalUuid) notifyProposalDesignChanged();
    callbacks.current.onLinksChanged?.();
    await load();
  }, [load, proposalUuid]);

  // Provider names and credential status are secondary: a failure leaves raw provider ids and no token prompt, and the dialog says why it is empty.
  const loadProviders = useCallback(() => designApi.listProviders().then(
    (list) => { setProviders(list); setProvidersFailed(false); },
    () => { setProviders([]); setProvidersFailed(true); },
  ), []);

  useEffect(() => {
    void load();
    void loadProviders();
  }, [load, loadProviders]);

  const seenReloadSignal = useRef(reloadSignal);
  useEffect(() => {
    if (seenReloadSignal.current === reloadSignal) return;
    seenReloadSignal.current = reloadSignal;
    void load();
  }, [reloadSignal, load]);

  const enabled = providers.filter((p) => p.enabled);
  const providerById = new Map(providers.map((p) => [p.id, p]));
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
          {links.map((link) => {
            const provider = providerById.get(link.providerId);
            const canList = provider?.enabled && provider.capabilities.listAssets && link.kind === "file";
            return (
              <DesignLinkCard
                key={link.uuid}
                link={link}
                providerName={provider?.displayName ?? link.providerId}
                canWrite={canWrite}
                canSnapshot={!!provider?.enabled && !!provider.capabilities.snapshot?.length}
                embeddable={link.kind !== "frame" && canEmbed(provider)}
                onChanged={reloadAfterChange}
                onAddFrames={canList ? () => setFrameFile(link) : undefined}
                closed={closed}
              />
            );
          })}
        </ul>
      )}

      {canWrite && (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => { void loadProviders(); setDialogOpen(true); }}>
            <Plus />
            {t("linkDesign")}
          </Button>
          {frameFile && (
            <FramePicker
              file={frameFile}
              target={target}
              links={links}
              onClose={() => setFrameFile(null)}
              onLinked={reloadAfterChange}
            />
          )}
          <LinkDesignDialog open={dialogOpen} onOpenChange={setDialogOpen} target={target} providers={enabled} providersFailed={providersFailed} onLinked={reloadAfterChange} />
        </>
      )}
    </div>
  );
}
