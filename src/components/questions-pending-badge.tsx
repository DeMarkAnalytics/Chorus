"use client";

import { MessageCircleQuestion } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** Card badge shown while the target has an open question round. */
export function QuestionsPendingBadge({ className }: { className?: string }) {
  const t = useTranslations("questions");
  return (
    <Badge
      variant="outline"
      data-testid="questions-pending-badge"
      className={cn(
        "gap-1 border-transparent bg-[#FFF3E0] px-1.5 py-0 text-[10px] font-medium text-[#E65100] dark:bg-[#3a2a12] dark:text-[#F0A050]",
        className
      )}
    >
      <MessageCircleQuestion className="h-3 w-3" aria-hidden="true" />
      {t("pendingBadge")}
    </Badge>
  );
}
