"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { PixelCanvas, type PixelCanvasEffect } from "@/components/pixel-canvas";
import {
  assignHomeSlots,
  placeAgents,
  type PlacedAgent,
} from "@/lib/pixel-scene-layout";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { WorkspaceAgent } from "@/services/agent-activity.service";
import { getProjectWorkspaceAgentsAction } from "@/app/(dashboard)/projects/[uuid]/actions";
import { useRealtimeEvent } from "@/contexts/realtime-context";
import { usePixelActivity } from "@/contexts/pixel-activity-context";

const PIXEL_RECHECK_MS = 30_000;

interface PixelCanvasWidgetProps {
  projectUuid: string;
  projectName: string;
}

// Project-scoped pixel-canvas "activity" view. It no longer renders its own
// standalone bottom-right button — the single bottom-right affordance is now the
// DaemonPresenceEntry (mounted at the shell). Instead this component:
//   1. keeps the project-scoped activity fetch + realtime refresh, and
//   2. is a CONTROLLED Dialog whose open-state comes from the shell-level
//      PixelActivityContext bridge (so the entry's "View activity" action opens
//      it), and
//   3. registers `available = true` while mounted so the entry knows a project
//      context is active and can SHOW the "View activity" affordance (absent on
//      global pages where this component is not mounted).
// It is mounted only inside the project branch of the dashboard layout (where a
// RealtimeProvider + projectUuid exist), per the pixel-view availability contract.
export function PixelCanvasWidget({ projectUuid, projectName }: PixelCanvasWidgetProps) {
  const t = useTranslations("pixelCanvas");
  const { open, setOpen, setAvailable } = usePixelActivity();
  const [placed, setPlaced] = useState<Array<PlacedAgent & WorkspaceAgent>>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const selected = placed.find((agent) => agent.key === selectedKey);
  const activityEntity = selected?.entity ?? selected?.wait?.entity;
  const entity = activityEntity ?? selected?.relatedEntity;
  const base = `/projects/${projectUuid}`;
  const entityHref = entity && (entity.type === "idea"
    ? `${base}/dashboard?panel=${entity.uuid}`
    : `${base}/${entity.type}s/${entity.uuid}`);
  const [overflowCount, setOverflowCount] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  // Home slots persist across fetches so agents do not hop between seats.
  const homesRef = useRef<Map<string, number>>(new Map());
  // Only the newest fetch may update homes, so a late response cannot reseat agents.
  const fetchSeqRef = useRef(0);
  const shownProjectRef = useRef(projectUuid);
  const openRef = useRef(open);
  const labels = useMemo(
    () => ({
      desks: t("zoneDesks"),
      library: t("zoneLibrary"),
      whiteboards: t("zoneWhiteboards"),
      arcade: t("zoneArcade"),
    }),
    [t],
  );
  const total = placed.length + overflowCount;
  const countText =
    overflowCount > 0
      ? t("agentCountHidden", { count: total, hidden: overflowCount })
      : t("agentCount", { count: total });
  const [effects, setEffects] = useState<PixelCanvasEffect[]>([]);

  // Announce to the shell-level bridge that a project-scoped pixel view is
  // mountable while this component lives; clear it on unmount (navigating away
  // from the project) so the entry's "View activity" affordance disappears
  // rather than opening an empty/stale view. Also close the view on unmount so a
  // lingering `open=true` can't reopen it on the next project.
  useEffect(() => {
    setAvailable(true);
    return () => {
      setAvailable(false);
      setOpen(false);
    };
  }, [setAvailable, setOpen]);

  const fetchAgents = useCallback(async () => {
    if (!openRef.current) return;
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;
    const result = await getProjectWorkspaceAgentsAction(projectUuid).catch(() => null);
    if (seq !== fetchSeqRef.current) return;
    if (!result?.success || !result.data) {
      if (result?.accessDenied) {
        setPlaced([]);
        setSelectedKey("");
        setOverflowCount(0);
      }
      setRefreshFailed(true);
      return;
    }
    setRefreshFailed(false);

    const agents = result.data;
    const homes = assignHomeSlots(agents.map((a) => a.key), homesRef.current);
    homesRef.current = homes;
    setPlaced(placeAgents(agents, homes));
    setSelectedKey((key) => homes.has(key) ? key : "");
    setOverflowCount(agents.length - homes.size);
  }, [projectUuid]);

  // A project switch discards the previous project's seats and details.
  useEffect(() => {
    if (shownProjectRef.current === projectUuid) return;
    shownProjectRef.current = projectUuid;
    homesRef.current = new Map();
    setRefreshFailed(false);
    setPlaced([]);
    setSelectedKey("");
    setOverflowCount(0);
  }, [projectUuid]);

  // Fetch immediately when opened. Heartbeat reports and expired sessions may
  // not emit project events, so keep a periodic refresh while visible.
  useEffect(() => {
    openRef.current = open;
    if (!open) {
      setRefreshFailed(false);
      setPlaced([]);
      setSelectedKey("");
      setOverflowCount(0);
      return;
    }
    void fetchAgents();
    const id = setInterval(fetchAgents, PIXEL_RECHECK_MS);
    return () => {
      clearInterval(id);
      fetchSeqRef.current++;
    };
  }, [open, fetchAgents]);

  useRealtimeEvent(fetchAgents, { onMount: false });

  const handleEffectsConsumed = useCallback(() => {
    setEffects([]);
  }, []);

  // Controlled Dialog only — the trigger is the DaemonPresenceEntry's
  // "View activity" action (via the PixelActivityContext bridge).
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-4xl max-h-[90dvh] overflow-y-auto p-4">
        <DialogTitle className="text-sm">
          {projectName} — {t("title")}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t("title")}
        </DialogDescription>
        <div className="overflow-hidden rounded-lg border border-border">
          <PixelCanvas
            agents={placed}
            projectName={projectName}
            countText={countText}
            labels={labels}
            collapsed={!open}
            effects={effects}
            onEffectsConsumed={handleEffectsConsumed}
            onAgentSelect={setSelectedKey}
            selectedKey={selectedKey}
          />
        </div>
        {refreshFailed && <p role="status" className="text-sm text-muted-foreground">{t("refreshFailed")}</p>}
        {placed.length > 0 && (
          <div className="flex flex-wrap items-start gap-3">
            <Select value={selectedKey} onValueChange={setSelectedKey}>
              <SelectTrigger aria-label={t("inspectAgent")} className="max-w-full" size="sm">
                <SelectValue placeholder={t("inspectAgent")} />
              </SelectTrigger>
              <SelectContent>
                {placed.map((agent) => <SelectItem key={agent.key} value={agent.key}>{agent.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {selected && (
              <section aria-label={t("agentActivity")} className="min-w-52 flex-1 rounded-md border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="break-all font-medium">{selected.name}</h3>
                  <Badge variant="secondary">{t(`state.${selected.activity}`)}</Badge>
                  <span className="text-xs text-muted-foreground">{t(`source.${selected.source}`)}</span>
                </div>
                <p className="mt-1 wrap-anywhere text-muted-foreground">
                  {selected.wait
                    ? t(selected.wait.kind === "review" ? "waitingForReview" : `waitingOn.${selected.wait.on}`)
                    : selected.reason || t(`reason.${selected.source === "reported" ? "reported" : selected.activity}`)}
                </p>
                {selected.wait && selected.reason && (
                  <p className="mt-1 wrap-anywhere text-muted-foreground">{selected.reason}</p>
                )}
                {entity && entityHref && (
                  <p className="mt-1 wrap-anywhere">
                    {!activityEntity && <span className="me-1 text-muted-foreground">{t("relatedWork")}</span>}
                    <Link
                      href={entityHref}
                      onClick={() => setOpen(false)}
                      className="font-medium text-foreground underline underline-offset-4"
                    >
                      {entity.title || t(`entity.${entity.type}`)}
                    </Link>
                  </p>
                )}
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
