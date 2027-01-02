"use client";

import { useTranslations } from "next-intl";
import { formatDateTime } from "@/lib/format-date";
import type { TaskBlockNotice } from "@/lib/task-block-notice";

export function TaskBlockNoticeDetails({ notice, className }: { notice: TaskBlockNotice; className?: string }) {
  const t = useTranslations("notifications");
  const endTime = notice.until ? formatDateTime(notice.until) : "";
  const status = [
    notice.hasDependencies && t("taskDependenciesStillWaiting"),
    notice.waitingForSet && t("taskSetStillWaiting"),
    notice.hasDependencies === false && !notice.waitingForSet && t("taskCanStart"),
  ].filter(Boolean).join(" ");

  return (
    <div className={className}>
      <div className="truncate" title={notice.reason}>{notice.reason}</div>
      {endTime && <div>{t("taskBlockEndTime", { time: endTime })}</div>}
      {status && <div>{status}</div>}
    </div>
  );
}
