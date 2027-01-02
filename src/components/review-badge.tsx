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
          ? "border-border text-muted-foreground"
          : "border-info-border bg-info-surface font-semibold text-info-text",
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
      className="flex shrink-0 items-center justify-center rounded-md border border-dashed border-muted-foreground bg-secondary text-muted-foreground"
    >
      <ClipboardCheck className="size-1/2" />
    </span>
  );
}
