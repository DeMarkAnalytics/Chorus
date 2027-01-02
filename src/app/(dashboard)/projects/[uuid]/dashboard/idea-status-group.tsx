"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { PresenceIndicator } from "@/components/ui/presence-indicator";
import { IdeaCard, type IdeaCardItem } from "./idea-card";

interface IdeaStatusGroupProps {
  status: string;
  ideas: IdeaCardItem[];
  defaultOpen?: boolean;
  onIdeaClick?: (uuid: string) => void;
}

// The dot of a group has the text color of its state. "To Do" is a ring, because its work has not started.
// Tailwind only finds whole class names, so none of them is put together from parts.
const statusDotClasses: Record<string, string> = {
  human_conduct_required: "bg-warning-text",
  in_progress: "bg-info-text",
  todo: "border-[1.5px] border-muted-foreground",
  done: "bg-status-done-text",
};

const statusI18nKeys: Record<string, string> = {
  todo: "todo",
  in_progress: "inProgress",
  human_conduct_required: "humanConductRequired",
  done: "done",
};

export function IdeaStatusGroup({
  status,
  ideas,
  defaultOpen = true,
  onIdeaClick,
}: IdeaStatusGroupProps) {
  const t = useTranslations("ideaTracker");
  const hasIdeas = ideas.length > 0;
  const [isOpen, setIsOpen] = useState(hasIdeas ? defaultOpen : false);

  const statusKey = statusI18nKeys[status] || "todo";
  const dotClass = statusDotClasses[status] || statusDotClasses.todo;

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-0 pb-1.5 pt-0">
        {isOpen ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
        )}
        {/* Status dot */}
        <span data-testid={`idea-group-dot-${status}`} className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
        <span className={`text-[13px] font-medium transition-colors group-hover:text-foreground ${hasIdeas ? "text-foreground/80" : "text-muted-foreground/60"}`}>
          {t(`status.${statusKey}`)}
        </span>
        <span className="text-[12px] text-muted-foreground transition-colors group-hover:text-foreground">
          {ideas.length}
        </span>
      </CollapsibleTrigger>

      {hasIdeas && (
        <CollapsibleContent>
          <div className="overflow-hidden rounded-lg bg-card">
            {ideas.map((idea, idx) => (
              <div key={idea.uuid}>
                {idx > 0 && (
                  <div className="mx-0 h-px bg-border" />
                )}
                <PresenceIndicator entityType="idea" entityUuid={idea.uuid} badgeInside>
                  <IdeaCard idea={idea} onClick={onIdeaClick} />
                </PresenceIndicator>
              </div>
            ))}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}
