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
  const [roundNumber, setRoundNumber] = useState(initial);
  // A router.refresh() re-seeds it, so a missed realtime event cannot leave it stale.
  useEffect(() => setRoundNumber(initial), [initial]);

  const load = useCallback(async () => {
    const result = await getQuestionRoundsAction(targetType, targetUuid);
    if (!result.success) return;
    setRoundNumber(openRoundNumber(result.data));
  }, [targetType, targetUuid]);

  useRealtimeEntityEvent(targetType, targetUuid, () => {
    void load();
  });

  return roundNumber;
}
