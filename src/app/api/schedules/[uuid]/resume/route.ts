import { resumeSchedule } from "@/services/schedule.service";
import { withScheduleAccess } from "../../handler";

export const POST = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  resumeSchedule(companyUuid, actor, uuid),
);
