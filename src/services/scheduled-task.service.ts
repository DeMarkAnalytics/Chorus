import type { Schedule } from "@/generated/prisma/client";
import { createTaskAssignmentActivityInTx } from "@/services/activity.service";
import { validateScheduleAssignee, type ScheduleTemplate, type ScheduleTransaction } from "@/services/schedule.service";
import { claimTaskInTx, createAcceptanceCriteria, createTaskInTx } from "@/services/task.service";

export function localTime(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const day = `${fields.year}-${fields.month}-${fields.day}`;
  const time = `${fields.hour}:${fields.minute}`;
  return { date: day, time, datetime: `${day} ${time}` };
}

export async function createScheduledTaskInTx(
  tx: ScheduleTransaction,
  source: Pick<Schedule, "uuid" | "companyUuid" | "projectUuid" | "assigneeUuid" | "createdByType" | "createdByUuid" | "timezone" | "template">
    & Partial<Pick<Schedule, "isDeploy">>,
  runTime: Date,
  sourceName: { scheduleName: string } | { atJobName: string },
) {
  const { uuid, companyUuid, projectUuid, createdByUuid, assigneeUuid } = source;
  const actorType = source.createdByType === "agent" ? "agent" : "user";
  const local = localTime(runTime, source.timezone);
  await validateScheduleAssignee(companyUuid, projectUuid, assigneeUuid, tx);

  const template = source.template as unknown as ScheduleTemplate;
  const title = template.title.replace(/{{(date|time|datetime)}}/g, (_, key: keyof typeof local) => local[key]);
  const created = await createTaskInTx(tx, {
    companyUuid,
    projectUuid,
    createdByUuid,
    title,
    description: template.description,
    priority: template.priority,
    storyPoints: template.storyPoints,
    ...(source.isDeploy !== undefined && { isDeploy: source.isDeploy }),
  });
  const taskUuid = created.task.uuid;
  await createAcceptanceCriteria(taskUuid, template.acceptanceCriteriaItems, tx);
  const claimed = await claimTaskInTx(tx, {
    companyUuid,
    taskUuid,
    assigneeType: "agent",
    assigneeUuid,
    assignedByType: actorType,
    assignedByUuid: createdByUuid,
  });
  const assignment = await createTaskAssignmentActivityInTx(tx, claimed.task, {
    actorType: "system",
    actorUuid: uuid,
    value: { assigneeType: "agent", assigneeUuid, agentUuid: assigneeUuid, assignedBy: createdByUuid, ...sourceName },
  });

  return {
    taskUuid,
    publish: () => {
      assignment.publish();
      created.publish();
      claimed.publish();
    },
  };
}
