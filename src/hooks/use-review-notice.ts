"use client";

import { useEffect, useState } from "react";
import { loadReviewNotice, type ReviewNoticeKind } from "@/app/(dashboard)/projects/review-notice";

/** A dialog's review warning: undefined while it loads, null for none. Read again each time `enabled` turns true. */
export function useReviewNotice(targetType: "task" | "proposal", targetUuid: string, enabled: boolean) {
  const [notice, setNotice] = useState<ReviewNoticeKind | null>();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setNotice(undefined);
    loadReviewNotice(targetType, targetUuid).then((result) => !cancelled && setNotice(result));
    return () => {
      cancelled = true;
    };
  }, [targetType, targetUuid, enabled]);

  // Kept after `enabled` turns false, so the box stays while the dialog fades out.
  return enabled ? notice : notice ?? null;
}
