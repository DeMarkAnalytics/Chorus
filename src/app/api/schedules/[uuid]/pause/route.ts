import { pauseSchedule } from "@/services/schedule.service";
import { withScheduleAccess } from "../../handler";

export const POST = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  pauseSchedule(companyUuid, actor, uuid),
);
