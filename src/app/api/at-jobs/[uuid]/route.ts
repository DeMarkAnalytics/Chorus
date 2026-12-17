import { deleteAtJob, getAtJob, updateAtJob } from "@/services/at-job.service";
import { withScheduleAccess } from "../../schedules/handler";
import { parseAtJobInput, updateAtJobInput } from "../input";

export const GET = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  getAtJob(companyUuid, actor, uuid),
);

export const PATCH = withScheduleAccess<{ uuid: string }>(async (companyUuid, actor, request, { uuid }) =>
  updateAtJob(companyUuid, actor, uuid, await parseAtJobInput(request, updateAtJobInput)),
);

// Also the "Dismiss" action for a missed job.
export const DELETE = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  deleteAtJob(companyUuid, actor, uuid),
);
