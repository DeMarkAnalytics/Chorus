"use client";

import { useCallback, useEffect, useState } from "react";
import { ElaborationPanel, type QuestionPanelData } from "@/components/elaboration-panel";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { openRoundNumber } from "@/types/question-round";
import {
  getQuestionRoundsAction,
  type PanelTargetType,
  type QuestionRoundsData,
} from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";

function toPanelData(data: QuestionRoundsData): QuestionPanelData {
  const questions = data.rounds.flatMap((r) => r.questions);
  return {
    rounds: data.rounds,
    summary: {
      totalQuestions: questions.length,
      answeredQuestions: questions.filter((q) => q.answer).length,
    },
  };
}

interface QuestionRoundsSectionProps {
  targetType: PanelTargetType;
  targetUuid: string;
  className?: string;
  // Reports the open round's number (null when none) after each load, so the host can disable its submit control.
  onOpenRoundChange?: (roundNumber: number | null) => void;
}

/** The "Questions" section on Task, Proposal and Document detail views; renders nothing until a round exists. */
export function QuestionRoundsSection({ targetType, targetUuid, className, onOpenRoundChange }: QuestionRoundsSectionProps) {
  const [data, setData] = useState<QuestionRoundsData | null>(null);

  const load = useCallback(async () => {
    const result = await getQuestionRoundsAction(targetType, targetUuid);
    if (result.success) setData(result.data);
    // A failed lookup unblocks the host; the server gate still refuses an open round.
    else onOpenRoundChange?.(null);
  }, [targetType, targetUuid, onOpenRoundChange]);

  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  useRealtimeEntityEvent(targetType, targetUuid, () => {
    void load();
  });

  useEffect(() => {
    if (data) onOpenRoundChange?.(openRoundNumber(data));
  }, [data, onOpenRoundChange]);

  if (!data || data.rounds.length === 0) return null;

  return (
    <div className={className} data-testid="question-rounds-section">
      <ElaborationPanel
        targetType={targetType}
        targetUuid={targetUuid}
        elaboration={toPanelData(data)}
        onRefresh={load}
        viewerUuid={data.viewer.uuid}
      />
    </div>
  );
}
