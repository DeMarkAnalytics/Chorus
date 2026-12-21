import type { ScheduleTemplate } from "@/services/schedule.service";

export type ScheduleOutcome = "created" | "skipped" | "missed" | "failed";

export interface ScheduleDto {
  uuid: string;
  projectUuid: string;
  assigneeUuid: string;
  name: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  isDeploy: boolean;
  template: ScheduleTemplate;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunOutcome: ScheduleOutcome | null;
  lastTaskUuid: string | null;
  lastTaskProjectUuid?: string | null;
}

export interface ScheduleRunDto {
  uuid: string;
  scheduledFor: string;
  startedAt: string;
  trigger: "cron" | "manual";
  outcome: ScheduleOutcome;
  taskUuid: string | null;
  taskProjectUuid?: string | null;
  error: string | null;
  missedCount: number | null;
}

export interface ScheduleProject {
  uuid: string;
  name: string;
  canEdit: boolean;
}

export interface ScheduleOptions {
  projects: ScheduleProject[];
  assignees: { uuid: string; name: string }[];
}

export interface AtJobDto extends Pick<ScheduleDto, "uuid" | "projectUuid" | "assigneeUuid" | "name" | "timezone" | "enabled" | "template"> {
  state: "pending" | "missed";
  runAt: string;
  lastError: string | null;
}
