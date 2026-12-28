"use client";

import { useTranslations } from "next-intl";
import { ClipboardCheck, User, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ReviewRelation } from "@/services/review-verdict.service";

/** Says whether a verdict came from the author of the work. No badge when Chorus can't tell. */
export function ReviewBadge({ relation }: { relation: ReviewRelation }) {
  const t = useTranslations("comments");
  if (relation === "unknown") return null;

  const self = relation === "self";
  const Icon = self ? User : Users;
  return (
    <Badge
      variant="outline"
      data-testid="review-badge"
      className={cn(
        "h-[18px] px-1.5 text-[10px] [&>svg]:size-[11px]",
        self
          ? "border-[#BDB6AC] text-[#57534E] dark:border-[#5A534D] dark:text-[#D6CFC7]"
          : "border-transparent bg-[#C5DDF7] font-semibold text-[#0B4A94] dark:bg-[#27507D] dark:text-[#B5D8FA]",
      )}
    >
      <Icon aria-hidden />
      {t(self ? "selfReview" : "independent")}
    </Badge>
  );
}

/** Stands in for the avatar of a sub-agent that reviewed. Square, so it can't be mistaken for an agent or a person. */
export function ReviewerAvatar({ size }: { size: number }) {
  return (
    <span
      aria-hidden
      data-testid="reviewer-avatar"
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-md border border-dashed border-[#9A938A] bg-[#F5F2EC] text-[#57534E] dark:border-[#8F877F] dark:bg-[#37322F] dark:text-[#D6CFC7]"
    >
      <ClipboardCheck className="size-1/2" />
    </span>
  );
}
