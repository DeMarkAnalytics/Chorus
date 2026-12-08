"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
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
  type SceneAgent,
} from "@/lib/pixel-scene-layout";
import type { TaskSessionInfo } from "@/services/session.service";
import { getProjectActiveSessionsAction } from "@/app/(dashboard)/projects/[uuid]/actions";
import { useRealtimeEvent } from "@/contexts/realtime-context";
import { usePixelActivity } from "@/contexts/pixel-activity-context";

const PIXEL_RECHECK_MS = 30_000;

/** One scene agent per online agent; every listed worker is on a task, so working. */
export function sceneAgentsFromSessions(sessions: readonly TaskSessionInfo[]): SceneAgent[] {
  const byAgent = new Map<string, SceneAgent>();
  for (const s of sessions) {
    if (!byAgent.has(s.agentUuid)) {
      byAgent.set(s.agentUuid, { key: s.agentUuid, name: s.agentName, activity: "working" });
    }
  }
  return [...byAgent.values()];
}

interface PixelCanvasWidgetProps {
  projectUuid: string;
  projectName: string;
}

// Project-scoped pixel-canvas "activity" view. It no longer renders its own
// standalone bottom-right button — the single bottom-right affordance is now the
// DaemonPresenceEntry (mounted at the shell). Instead this component:
//   1. keeps the project-scoped active-sessions fetch + realtime refresh, and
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
  const [placed, setPlaced] = useState<PlacedAgent[]>([]);
  const [overflowCount, setOverflowCount] = useState(0);
  // Home slots persist across fetches so agents do not hop between seats.
  const homesRef = useRef<Map<string, number>>(new Map());
  // Only the newest fetch may update homes, so a late response cannot reseat agents.
  const fetchSeqRef = useRef(0);
  const shownProjectRef = useRef(projectUuid);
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

  const fetchSessions = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    const result = await getProjectActiveSessionsAction(projectUuid);
    if (seq !== fetchSeqRef.current || !result.success || !result.data) return;

    const agents = sceneAgentsFromSessions(result.data);
    const homes = assignHomeSlots(agents.map((a) => a.key), homesRef.current);
    homesRef.current = homes;
    setPlaced(placeAgents(agents, homes));
    setOverflowCount(agents.length - homes.size);
  }, [projectUuid]);

  // A project switch on the mounted widget starts from an empty scene and fetches at once;
  // the fetch's sequence bump drops the old project's in-flight response. Mount is left to useRealtimeEvent.
  useEffect(() => {
    if (shownProjectRef.current === projectUuid) return;
    shownProjectRef.current = projectUuid;
    homesRef.current = new Map();
    setPlaced([]);
    setOverflowCount(0);
    void fetchSessions();
  }, [projectUuid, fetchSessions]);

  // Initial fetch + SSE-driven refresh via context
  useRealtimeEvent(fetchSessions);

  // Re-check while open: a crashed CLI turn or expired lease emits no event.
  useEffect(() => {
    if (!open) return;
    const id = setInterval(fetchSessions, PIXEL_RECHECK_MS);
    return () => clearInterval(id);
  }, [open, fetchSessions]);

  const handleEffectsConsumed = useCallback(() => {
    setEffects([]);
  }, []);

  // Controlled Dialog only — the trigger is the DaemonPresenceEntry's
  // "View activity" action (via the PixelActivityContext bridge).
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-4xl p-4">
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
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
