"use client";

import { useCallback, useState } from "react";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import {
  getQuestionRoundsAction,
  type PanelTargetType,
} from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";

/** The number of the target's open question round, or null; seeded by the server and refreshed on the target's realtime events. */
export function useOpenQuestionRound(targetType: PanelTargetType, targetUuid: string, initial: number | null): number | null {
  const [roundNumber, setRoundNumber] = useState(initial);

  const load = useCallback(async () => {
    const result = await getQuestionRoundsAction(targetType, targetUuid);
    if (!result.success) return;
    const { open, pendingRoundUuid, rounds } = result.data;
    setRoundNumber(open ? (rounds.find((r) => r.uuid === pendingRoundUuid)?.roundNumber ?? null) : null);
  }, [targetType, targetUuid]);

  useRealtimeEntityEvent(targetType, targetUuid, () => {
    void load();
  });

  return roundNumber;
}
