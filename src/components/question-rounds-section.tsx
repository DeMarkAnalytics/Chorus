"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ElaborationPanel, type QuestionPanelData } from "@/components/elaboration-panel";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import { useReplyOrder } from "@/hooks/use-reply-order";
import { openRoundNumber } from "@/types/question-round";
import {
  getQuestionRoundsAction,
  type PanelTargetType,
  type QuestionRoundsData,
} from "@/app/(dashboard)/projects/[uuid]/questions/question-round-actions";

function toPanelData(data: QuestionRoundsData): QuestionPanelData {
  // A withdrawn round's questions can no longer be answered, so they stay out of the counter.
  const questions = data.rounds.filter((r) => r.status !== "withdrawn").flatMap((r) => r.questions);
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
  const target = `${targetType}:${targetUuid}`;
  // Tagged with its target, so a soft navigation never shows or reports the previous target's rounds.
  const [loaded, setLoaded] = useState<{ target: string; data: QuestionRoundsData } | null>(null);
  const data = loaded?.target === target ? loaded.data : null;
  const order = useReplyOrder(target);
  const loadedTarget = useRef<string | null>(null);

  const load = useCallback(async () => {
    const mine = order.start();
    const result = await getQuestionRoundsAction(targetType, targetUuid).catch(() => null);
    if (result?.success) {
      if (!order.accept(mine)) return;
      loadedTarget.current = target;
      setLoaded({ target, data: result.data });
    } else if (order.isShown() && loadedTarget.current !== target) {
      // Only a first-load failure unblocks the host; the server gate still refuses an open round.
      onOpenRoundChange?.(null);
    }
  }, [target, targetType, targetUuid, onOpenRoundChange, order]);

  useEffect(() => {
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
