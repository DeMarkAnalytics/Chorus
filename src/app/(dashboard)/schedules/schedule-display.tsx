import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { cronstrueSummary } from "./cron-summary";
import type { ScheduleDto, ScheduleOutcome } from "./schedule-types";

export function CronSummary({ cron, timezone }: Pick<ScheduleDto, "cron" | "timezone">) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const summary = cronstrueSummary(cron, locale) ?? t("customSchedule");

  return (
    <>
      <div className="font-medium">{summary}</div>
      <div className="text-xs text-muted-foreground">
        <code>{cron}</code> · {timezone}
      </div>
    </>
  );
}

export function ScheduleOutcomeBadge({ outcome }: { outcome: ScheduleOutcome }) {
  const t = useTranslations("schedules.outcomes");
  return <Badge variant={outcome === "failed" ? "destructive" : outcome === "created" ? "default" : "secondary"}>
    {t(outcome)}
  </Badge>;
}

export function ScheduleTaskLink({ uuid, projectUuid }: { uuid: string; projectUuid: string }) {
  const t = useTranslations("schedules");
  return (
    <Link className="text-primary underline underline-offset-4" href={`/projects/${projectUuid}/tasks/${uuid}`}>
      {t("viewTask")}
    </Link>
  );
}

export function formatScheduleDate(date: string, locale: string, timeZone: string) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "short", timeZone,
  }).format(new Date(date));
}
