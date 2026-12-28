"use client";

import { useTranslations } from "next-intl";
import { ClipboardCheck, User, Users } from "lucide-react";
import type { CommentResponse } from "@/services/comment.service";

type Relation = NonNullable<CommentResponse["review"]>["relation"];

/** Says whether a verdict came from the author of the work. No badge when Chorus can't tell. */
export function ReviewBadge({ relation }: { relation: Relation }) {
  const t = useTranslations("comments");
  if (relation === "unknown") return null;

  const self = relation === "self";
  const Icon = self ? User : Users;
  return (
    <span
      data-testid="review-badge"
      className={`inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[10px] font-medium ${
        self
          ? "border-[#BDB6AC] text-[#57534E] dark:border-[#5A534D] dark:text-[#D6CFC7]"
          : "border-transparent bg-[#C5DDF7] font-semibold text-[#0B4A94] dark:bg-[#27507D] dark:text-[#B5D8FA]"
      }`}
    >
      <Icon className="size-[11px] shrink-0" aria-hidden />
      {t(self ? "selfReview" : "independent")}
    </span>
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
