"use client";

import { useCallback, useEffect, useState } from "react";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import {
  getQuestionRoundsAction,
  type PanelTargetType,
} from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";
import { openRoundNumber } from "@/types/question-round";

/** The number of the target's open question round, or null; seeded by the server and refreshed on the target's realtime events. */
export function useOpenQuestionRound(targetType: PanelTargetType, targetUuid: string, initial: number | null): number | null {
  // Tagged with its target: a soft navigation reads the new server seed, and a stale response is ignored.
  const [state, setState] = useState({ targetUuid, roundNumber: initial });
  // A router.refresh() re-seeds it, so a missed realtime event cannot leave it stale.
  useEffect(() => setState({ targetUuid, roundNumber: initial }), [targetUuid, initial]);

  const load = useCallback(async () => {
    const result = await getQuestionRoundsAction(targetType, targetUuid);
    if (!result.success) return;
    setState({ targetUuid, roundNumber: openRoundNumber(result.data) });
  }, [targetType, targetUuid]);

  useRealtimeEntityEvent(targetType, targetUuid, () => {
    void load();
  });

  return state.targetUuid === targetUuid ? state.roundNumber : initial;
}
