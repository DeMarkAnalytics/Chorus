import { resumeAtJob } from "@/services/at-job.service";
import { withScheduleAccess } from "../../../schedules/handler";

export const POST = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  resumeAtJob(companyUuid, actor, uuid),
);
