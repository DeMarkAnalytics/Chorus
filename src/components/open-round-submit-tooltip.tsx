"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface OpenRoundSubmitTooltipProps {
  // The open round's number; null renders the children unwrapped.
  roundNumber: number | null;
  className?: string;
  children: ReactNode;
}

/** Explains a submit control disabled by an open question round; the wrapper takes hover because a disabled button cannot. */
export function OpenRoundSubmitTooltip({ roundNumber, className, children }: OpenRoundSubmitTooltipProps) {
  const t = useTranslations("questions");
  if (roundNumber === null) return <>{children}</>;
  const message = t("submitBlocked", { number: roundNumber });
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} aria-label={message} data-testid="open-round-submit-tooltip" className={cn("inline-flex", className)}>
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{message}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
