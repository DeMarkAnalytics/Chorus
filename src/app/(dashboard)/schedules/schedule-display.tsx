import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { ScheduleOutcome } from "./schedule-types";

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
