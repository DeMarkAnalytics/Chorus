"use client";

// The Designs section of the proposal page: a card between Document Drafts and Task Drafts that opens and closes.
// The page works out the first state and the number on the server. After that only the person opens or closes it.

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, CircleSlash, Palette } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useRouter } from "@/hooks/use-progress-router";
import { DesignWaiverNotice, NoDesignNeeded, type DesignWaiverView } from "./design-waiver";
import { DesignsPanel } from "./designs-panel";

interface DesignsSectionProps {
  proposalUuid: string;
  /** How the section starts. Later values are ignored: a page refresh never opens or closes it. */
  initialOpen: boolean;
  /** The server's number of linked designs, or null when it may not be shown. */
  count: number | null;
  /** When the server read `count`. A new value marks a newer reading. */
  countReadAt: number;
  canWrite: boolean;
  waiver: DesignWaiverView | null;
  canWaive: boolean;
  canUndoWaiver: boolean;
}

export function DesignsSection({ proposalUuid, initialOpen, count: serverCount, countReadAt, canWrite, waiver, canWaive, canUndoWaiver }: DesignsSectionProps) {
  const t = useTranslations("designLinks");
  const router = useRouter();
  const [open, setOpen] = useState(initialOpen);
  // Off until the person's first click. A section that starts open must not play the opening animation when the page loads.
  const [animated, setAnimated] = useState(false);
  const [count, setCount] = useState(serverCount);
  // The panel on screen. `opening` counts the person's openings: each draws a new panel, which loads its own list. `reload` asks that panel for its list again.
  const [panel, setPanel] = useState({ opening: 0, reload: 0 });
  // The list of this opening has arrived. From then on its number is the one shown.
  const [listLoaded, setListLoaded] = useState(false);
  // A design was changed from the list and the new list is not back yet.
  const [changePending, setChangePending] = useState(false);
  const [seenReadAt, setSeenReadAt] = useState(countReadAt);

  // A newer server reading replaces the number, except while the open list shows its own.
  if (seenReadAt !== countReadAt) {
    setSeenReadAt(countReadAt);
    if (!(open && listLoaded)) setCount(serverCount);
  }

  // Only an open panel reports its list. While the closing animation still shows it, the panel is told that it is closed, so a late list never reaches a closed header.
  function onLinksLoaded(linked: number) {
    setCount(linked);
    setListLoaded(true);
    setChangePending(false);
  }

  // After a change the page reads its number and first state again: a closed header shows that number, and the browser's Back button brings both back.
  // `from` is the opening whose panel made the change. If a later opening is on screen when the change ends, its list may be from before the change, so that panel loads again.
  function onLinksChanged(from: number) {
    setChangePending(true);
    setPanel((now) => (now.opening === from ? now : { ...now, reload: now.reload + 1 }));
    router.refresh();
  }

  function toggle(next: boolean) {
    setOpen(next);
    setAnimated(true);
    // Closed after a change, before its list came back: that list reports to nobody now, so the page's number is the newest there is.
    if (!next && changePending) setCount(serverCount);
    if (next) setPanel((now) => ({ ...now, opening: now.opening + 1 }));
    setListLoaded(false);
    setChangePending(false);
  }

  const Arrow = open ? ChevronUp : ChevronDown;

  return (
    <Card data-testid="designs-section" className="border-[#E5E2DC] dark:border-[#2a2a2e] shadow-none rounded-2xl gap-0 py-0 overflow-hidden">
      <Collapsible open={open} onOpenChange={toggle}>
        {/* The whole header is one button, with nothing else to click inside it. The ring is inset because the card clips. */}
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl px-6 py-4 text-left outline-none transition-colors hover:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset data-[state=open]:rounded-b-none">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <Palette className="h-[18px] w-[18px] shrink-0 text-primary" aria-hidden />
            <span className="text-sm font-semibold leading-none text-foreground">{t("title")}</span>
            {count !== null && (
              <Badge variant="secondary" data-testid="designs-count" className="border-0 bg-secondary text-[11px] font-medium text-muted-foreground">
                {count}
              </Badge>
            )}
            {waiver && (
              // py-px: with its border this badge is as tall as the number, so the header keeps its height.
              <Badge variant="outline" data-testid="designs-waived" className="border-border py-px text-[11px] font-medium text-foreground">
                <CircleSlash aria-hidden />
                {t("waiver.title")}
              </Badge>
            )}
          </span>
          <Arrow className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </CollapsibleTrigger>
        {/* Closed, nothing inside is rendered once the closing animation ends. Until then the panel is told that it is closed: it loads no list, no preview and no session. */}
        <CollapsibleContent className={animated ? undefined : "data-[state=open]:animate-none"}>
          <div className="space-y-4 border-t border-secondary px-6 py-5">
            {waiver && <DesignWaiverNotice proposalUuid={proposalUuid} waiver={waiver} canUndo={canUndoWaiver} />}
            <DesignsPanel
              key={panel.opening}
              proposalUuid={proposalUuid}
              canWrite={canWrite}
              closed={!open}
              reloadSignal={panel.reload}
              onLinksLoaded={onLinksLoaded}
              onLinksChanged={() => onLinksChanged(panel.opening)}
            />
            {canWaive && <NoDesignNeeded proposalUuid={proposalUuid} />}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
