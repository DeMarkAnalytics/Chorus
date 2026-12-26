"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ExternalLink, Frame, ImageOff, Loader2, Pin, RefreshCw, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { designApi, type DesignLinkDto, type DesignPreviewData } from "./api";
import { useDesignErrorText } from "./use-design-error";

interface PanelCardProps {
  link: DesignLinkDto;
  providerName: string;
  canWrite: boolean;
  canSnapshot: boolean;
  // The provider can embed and open live sessions: only then is a session fetched on load.
  embeddable: boolean;
  // Reloads the link list; called after a refresh (a failed one adds an error snapshot) and after an unlink.
  onChanged: () => unknown;
  onAddFrames?: () => void;
  // The panel is closed and shows the card only until its closing animation ends: the card asks for no preview or session and draws no new live preview.
  closed?: boolean;
  viewOnly?: false;
}

// The Designs tab of the Documents page: the stored picture and, with `canWrite`, "Open in editor". Nothing else.
interface ViewOnlyCardProps {
  link: DesignLinkDto;
  providerName: string;
  canWrite: boolean;
  viewOnly: true;
  // A line under the tool and kind, such as the document a proposal's design is also on.
  detail?: ReactNode;
}

type DesignLinkCardProps = PanelCardProps | ViewOnlyCardProps;

// A view-only card has none of the panel's options. With `embeddable` off it asks for no session or preview when it appears.
const VIEW_ONLY: Pick<PanelCardProps, "canSnapshot" | "embeddable" | "onChanged" | "onAddFrames" | "closed"> = {
  canSnapshot: false, embeddable: false, onChanged: () => {},
};

const TRIGGER_KEYS: Record<string, string> = { manual: "triggerManual", proposal_submit: "triggerSubmit", proposal_approve: "triggerApprove" };

// OpenPencil needs storage and WebSockets. Keep an opaque origin everywhere else.
function embedSandbox(providerId: string, url: string, configuredOrigin?: string) {
  if (providerId === "openpencil" && configuredOrigin && configuredOrigin !== window.location.origin &&
      URL.canParse(url) && new URL(url).origin === configuredOrigin) {
    // Its "Open in OpenPencil" link opens a tab. That tab must leave the sandbox, or signing in there fails.
    return "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";
  }
  return "allow-scripts";
}

function SavedTime({ savedAt }: { savedAt: string | null }) {
  const t = useTranslations("designLinks");
  const locale = useLocale();
  if (!savedAt) return <span>{t("saveTimeUnknown")}</span>;
  const time = new Date(savedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  return <time dateTime={savedAt}>{t("designSaved", { time })}</time>;
}

export function DesignLinkCard(props: DesignLinkCardProps) {
  const { link, providerName, canWrite } = props;
  const viewOnly = props.viewOnly === true;
  const { canSnapshot, embeddable, onChanged, onAddFrames, closed = false } = props.viewOnly ? VIEW_ONLY : props;
  const t = useTranslations("designLinks");
  const errorText = useDesignErrorText();
  const [session, setSession] = useState<DesignPreviewData | null>(null);
  const [reload, setReload] = useState(0);
  const [sessionError, setSessionError] = useState("");
  const [busy, setBusy] = useState<"refresh" | "unlink" | "editor" | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const title = link.title || link.externalId;
  // Read through a ref, so closing neither clears the preview on screen nor loads it again.
  const closedNow = useRef(closed);
  useEffect(() => { closedNow.current = closed; });

  // Readers can reuse a live preview without starting a session. A new snapshot retries either path.
  const latestSnapshotUuid = link.latestSnapshot?.uuid;
  useEffect(() => {
    setSessionError("");
    setSession(null);
    if (!embeddable) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    async function load(attempt: number) {
      if (closedNow.current) return;
      try {
        const data: DesignPreviewData = await (canWrite ? designApi.session(link.uuid) : designApi.preview(link.uuid));
        // An answer that arrives after closing is dropped too: it would draw the live preview, which loads the design tool.
        if (cancelled || closedNow.current) return;
        // Back off through the 60-second claim lifetime. A crashed owner can then be replaced.
        if (data.embedReason === "pending") {
          if (attempt >= 6) {
            setSession({ ...data, embedPending: false, embedReason: "failed" });
            return;
          }
          retry = setTimeout(() => void load(attempt + 1), 1000 * 2 ** attempt);
        }
        setSession(data);
      } catch (error) {
        if (!cancelled) {
          setSession(null);
          setSessionError(errorText(error));
        }
      }
    }
    void load(0);
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [link.uuid, latestSnapshotUuid, canWrite, embeddable, errorText, reload]);

  // A document created here gets its first saved revision in a separate editor tab.
  useEffect(() => {
    if (session?.embedReason !== "not_saved") return;
    const retry = () => setReload((n) => n + 1);
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [session?.embedReason]);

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
  const offerShare = canWrite && link.providerId === "openpencil" && session?.embedReason === "not_opened";
  const share = () => run("refresh", async () => {
    const next = await designApi.session(link.uuid, "share");
    if (next.embedPending) setReload((n) => n + 1);
    else setSession(next);
  });
  const refresh = () => run("refresh", async () => {
    if (!canSnapshot) {
      setReload((n) => n + 1);
      return;
    }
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
  const shown = link.latestSnapshot?.error ? link.pinnedSnapshot : link.latestSnapshot;
  const imageUrl = shown?.imageUrl ?? null;
  const pinned = link.pinnedSnapshot;
  const latest = link.latestSnapshot;

  return (
    <li className="space-y-2" data-testid="design-link">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium wrap-anywhere text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground">{providerName} · {link.kind}</p>
          {props.viewOnly && props.detail}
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
            sandbox={embedSandbox(link.providerId, embedUrl, session?.embedOrigin)}
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-full w-full border-0"
          />
        ) : imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt={t("snapshotAlt", { title })} loading={viewOnly ? "lazy" : undefined} className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground" data-testid="design-placeholder">
            <ImageOff className="h-5 w-5" aria-hidden />
            {t("noPreview")}
          </div>
        )}
      </div>

      {/* Only while the image itself is on screen: a live preview is the design at full size. */}
      {!embedUrl && imageUrl && shown?.imageReduced && (
        <p className="text-xs text-muted-foreground" data-testid="image-reduced-note">{t("imageReduced")}</p>
      )}
      {latest && !latest.error && latest.uuid !== pinned?.uuid && (
        <p className="text-xs text-muted-foreground"><SavedTime savedAt={latest.sourceSavedAt} /></p>
      )}
      {pinned && (
        <p className="text-xs text-muted-foreground">{t("pinned")} · <SavedTime savedAt={pinned.sourceSavedAt} /></p>
      )}
      {/* Every design of a view-only card is a picture, so the note says nothing there. */}
      {link.kind === "frame" && !viewOnly && <p className="text-xs text-muted-foreground">{t("embedReasons.frame")}</p>}
      {!embedUrl && !offerShare && session?.embedReason && (
        <p role="status" className="text-xs text-muted-foreground">{t(`embedReasons.${session.embedReason}`)}</p>
      )}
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
          {offerShare && (
            <Button type="button" size="xs" variant="outline" disabled={busy !== null} onClick={share}>
              {t("sharePreview")}
            </Button>
          )}
          {(canSnapshot || embeddable) && (
            <Button type="button" size="xs" variant="outline" disabled={busy !== null} onClick={refresh}>
              {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {t("refresh")}
            </Button>
          )}
          {onAddFrames && (
            <Button type="button" size="xs" variant="outline" disabled={busy !== null} onClick={onAddFrames}>
              <Frame />
              {t("addFrames")}
            </Button>
          )}
          {/* View only: share, refresh and add frames are already off (no session, and VIEW_ONLY). Unlink is the one left to hide. */}
          {viewOnly ? null : confirmUnlink ? (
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
