"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Lightbulb, ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "@/hooks/use-progress-router";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { notifyProposalDesignChanged } from "@/components/design-links/api";
import { updateIdeaAction } from "../../ideas/actions";
import { IdeaDetailPanel } from "../../ideas/idea-detail-panel";

interface SourceIdea {
  uuid: string;
  title: string;
  content: string | null;
  status: string;
  assignee: {
    type: string;
    uuid: string;
    name: string;
    assignedAt: string | null;
    assignedBy: { type: string; uuid: string; name: string } | null;
  } | null;
  createdAt: string;
  includesUi: boolean | null;
  includesUiSetByType: string | null;
  canSetUiMark: boolean;
}

interface SourceIdeasCardProps {
  ideas: SourceIdea[];
  projectUuid: string;
  currentUserUuid: string;
  requireDesign: boolean;
}

export function SourceIdeasCard({
  ideas,
  projectUuid,
  currentUserUuid,
  requireDesign,
}: SourceIdeasCardProps) {
  const t = useTranslations("proposals");
  const tIdeas = useTranslations("ideas");
  const [selectedUuid, setSelectedUuid] = useState<string | null>(null);
  // Read from the list, so the panel shows an idea as it is after a save refreshed the page.
  const selectedIdea = ideas.find((idea) => idea.uuid === selectedUuid);
  const router = useRouter();
  // "Includes UI" on the idea panel is locked from a save until the page's reload has landed: an answer chosen
  // before the reload would be overwritten by the reload's older one. The save, its answer and the lock are held
  // here, not in the panel, so they outlive a panel that is closed and opened again.
  const [uiMarkBeingSaved, setUiMarkBeingSaved] = useState<{ ideaUuid: string; includesUi: boolean | null; setByType: string | null } | null>(null);
  const [isSavingUiMark, setIsSavingUiMark] = useState(false);
  const [isReloadingUiMark, startUiMarkReload] = useTransition();
  const isUiMarkLocked = isSavingUiMark || isReloadingUiMark;

  // Only the mark is sent, so the save logs no title or content edit. Then the checklist checks again and the
  // page reloads its data: "No design needed" depends on the mark.
  const saveUiMark = async (ideaUuid: string, includesUi: boolean | null) => {
    setUiMarkBeingSaved({ ideaUuid, includesUi, setByType: includesUi === null ? null : "user" });
    setIsSavingUiMark(true);
    try {
      // A request that got no answer is reported like a refusal, without a reload: with the network down the
      // reload would fail too, and Next would then leave the page.
      const result = await updateIdeaAction({ ideaUuid, projectUuid, includesUi }).catch(() => null);
      if (result?.success) {
        notifyProposalDesignChanged();
        // The transition lasts until the reloaded page shows only if `refresh` starts Next's reload synchronously,
        // inside this call. A router wrapper that put it off would end the lock early.
        startUiMarkReload(() => router.refresh());
      } else {
        toast.error(result?.error || tIdeas("updateFailed"));
      }
    } finally {
      setIsSavingUiMark(false);
    }
  };

  if (ideas.length === 0) {
    return null;
  }

  return (
    <>
      <Card className="border-[#E5E2DC] dark:border-[#2a2a2e] shadow-none rounded-2xl gap-0 py-0 overflow-hidden">
        <CardHeader className="border-b border-secondary px-5 py-4">
          <div className="flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-primary" />
            <CardTitle className="text-[13px] font-semibold text-foreground">
              {t("sourceIdeas")}
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-2 px-5 py-3">
          {ideas.map((idea) => (
            <button
              key={idea.uuid}
              onClick={() => setSelectedUuid(idea.uuid)}
              className="flex w-full items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-left transition-colors hover:bg-[#EDE9E3] dark:hover:bg-[#2a2a2e]"
            >
              <Lightbulb className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="flex-1 truncate text-xs font-medium text-primary">
                {idea.title}
              </span>
              <ArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </CardContent>
      </Card>

      {selectedIdea && (
        <IdeaDetailPanel
          // A panel of its own for each idea: an edit form still open or being saved never shows on another idea.
          key={selectedIdea.uuid}
          idea={selectedIdea}
          projectUuid={projectUuid}
          currentUserUuid={currentUserUuid}
          isUsedInProposal={true}
          uiMarkControl={
            requireDesign
              ? {
                  locked: isUiMarkLocked,
                  // Shown on its own idea only, and only while the lock lasts: after it the stored answer shows.
                  beingSaved: isUiMarkLocked && uiMarkBeingSaved?.ideaUuid === selectedIdea.uuid ? uiMarkBeingSaved : null,
                  save: (next) => saveUiMark(selectedIdea.uuid, next),
                }
              : undefined
          }
          onClose={() => setSelectedUuid(null)}
        />
      )}
    </>
  );
}
