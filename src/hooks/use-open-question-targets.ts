"use client";

import { useCallback, useEffect, useState } from "react";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { getOpenQuestionTargetsAction } from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";
import type { QuestionTargetType } from "@/types/question-round";

/** The project's targets of one type with an open question round; refreshes on that type's realtime events. */
export function useOpenQuestionTargets(projectUuid: string, targetType: QuestionTargetType): Set<string> {
  const [uuids, setUuids] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    const result = await getOpenQuestionTargetsAction(projectUuid, targetType);
    if (result.success) setUuids(new Set(result.data));
  }, [projectUuid, targetType]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtimeEntityTypeEvent(targetType, () => {
    void load();
  });

  return uuids;
}
