"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink, ImageOff, Loader2, Pin, RefreshCw, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { designApi, type DesignLinkDto, type DesignSessionData } from "./api";
import { useDesignErrorText } from "./use-design-error";

interface DesignLinkCardProps {
  link: DesignLinkDto;
  providerName: string;
  canWrite: boolean;
  // The provider can embed and open live sessions: only then is a session fetched on load.
  embeddable: boolean;
  // Reloads the link list; called after a refresh (a failed one adds an error snapshot) and after an unlink.
  onChanged: () => unknown;
}

const TRIGGER_KEYS: Record<string, string> = { manual: "triggerManual", proposal_submit: "triggerSubmit", proposal_approve: "triggerApprove" };

// Read-only embed: scripts may run, but without allow-same-origin the frame gets an opaque origin and cannot reach Chorus.
const EMBED_SANDBOX = "allow-scripts";

export function DesignLinkCard({ link, providerName, canWrite, embeddable, onChanged }: DesignLinkCardProps) {
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [session, setSession] = useState<DesignSessionData | null>(null);
  const [sessionError, setSessionError] = useState("");
  const [busy, setBusy] = useState<"refresh" | "unlink" | "editor" | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const title = link.title || link.externalId;

  // The embed URL only comes from a live session, which needs the write permission: read-only users see the snapshot image.
  // A new snapshot reloads the session so an embed URL that expired is replaced.
  const latestSnapshotUuid = link.latestSnapshot?.uuid;
  useEffect(() => {
    setSessionError("");
    if (!canWrite || !embeddable) {
      setSession(null);
      return;
    }
    let cancelled = false;
    designApi.session(link.uuid).then(
      (data) => !cancelled && setSession(data),
      (error) => {
        if (cancelled) return;
        setSession(null);
        setSessionError(errorText(error));
      },
    );
    return () => { cancelled = true; };
  }, [link.uuid, latestSnapshotUuid, canWrite, embeddable, errorText]);

  async function run(kind: "refresh" | "unlink" | "editor", action: () => Promise<unknown>) {
    setBusy(kind);
    try {
      await action();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  // A window opened after a fetch can be blocked as a popup, so use the loaded session, else open a blank tab first and point it at the URL.
  const openEditor = () => run("editor", async () => {
    if (session?.editorUrl) {
      window.open(session.editorUrl, "_blank", "noopener,noreferrer");
      return;
    }
    const tab = window.open("", "_blank");
    try {
      const { editorUrl } = await designApi.session(link.uuid);
      if (!tab) {
        window.open(editorUrl, "_blank", "noopener,noreferrer");
        return;
      }
      tab.opener = null;
      tab.location.href = editorUrl;
    } catch (error) {
      tab?.close();
      throw error;
    }
  });
  const refresh = () => run("refresh", async () => {
    try {
      await designApi.refresh(link.uuid);
      toast.success(t("refreshed"));
    } finally {
      await onChanged();
    }
  });
  const unlink = () => run("unlink", async () => {
    await designApi.unlink(link.uuid);
    toast.success(t("unlinked"));
    await onChanged();
  });

  const embedUrl = session?.embedUrl ?? null;
  // The pinned image stands in only when the latest snapshot failed; a successful snapshot without an image shows the placeholder.
  const imageUrl = (link.latestSnapshot?.error ? link.pinnedSnapshot?.imageUrl : link.latestSnapshot?.imageUrl) ?? null;
  const pinned = link.pinnedSnapshot;

  return (
    <li className="space-y-2" data-testid="design-link">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground" title={title}>{title}</p>
          <p className="text-xs text-muted-foreground">{providerName} · {link.kind}</p>
        </div>
        {pinned && (
          <Badge variant="outline" className="shrink-0 gap-1" data-testid="pin-badge">
            <Pin className="h-3 w-3" aria-hidden />
            {t("pinned")} · {t(TRIGGER_KEYS[pinned.trigger] ?? "triggerManual")}
          </Badge>
        )}
      </div>

      <div className="aspect-video overflow-hidden rounded-lg border border-border bg-secondary">
        {embedUrl ? (
          <iframe
            src={embedUrl}
            title={t("embedTitle", { title })}
            sandbox={EMBED_SANDBOX}
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-full w-full border-0"
          />
        ) : imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt={t("snapshotAlt", { title })} className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground" data-testid="design-placeholder">
            <ImageOff className="h-5 w-5" aria-hidden />
            {t("noPreview")}
          </div>
        )}
      </div>

      {link.latestSnapshot?.error && (
        <p role="alert" className="text-xs text-destructive">{t("snapshotFailed", { error: link.latestSnapshot.error })}</p>
      )}
      {sessionError && <p className="text-xs text-muted-foreground">{t("sessionUnavailable", { error: sessionError })}</p>}

      {canWrite && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" variant="outline" disabled={busy !== null} onClick={openEditor}>
            {busy === "editor" ? <Loader2 className="animate-spin" /> : <ExternalLink />}
            {t("openEditor")}
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy !== null} onClick={refresh}>
            {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            {t("refresh")}
          </Button>
          {confirmUnlink ? (
            <>
              <Button type="button" size="xs" variant="destructive" disabled={busy !== null} onClick={unlink}>
                {busy === "unlink" ? <Loader2 className="animate-spin" /> : <Unlink />}
                {t("confirmUnlink")}
              </Button>
              <Button type="button" size="xs" variant="ghost" disabled={busy !== null} onClick={() => setConfirmUnlink(false)}>{t("cancel")}</Button>
            </>
          ) : (
            <Button type="button" size="xs" variant="ghost" disabled={busy !== null} onClick={() => setConfirmUnlink(true)}>
              <Unlink />
              {t("unlink")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
