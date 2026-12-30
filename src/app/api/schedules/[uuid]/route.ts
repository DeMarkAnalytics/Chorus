import { deleteSchedule, getSchedule, updateSchedule } from "@/services/schedule.service";
import { withScheduleAccess } from "../handler";
import { parseScheduleInput, updateScheduleInput } from "../input";

export const GET = withScheduleAccess<{ uuid: string }>("view", (companyUuid, actor, _request, { uuid }) =>
  getSchedule(companyUuid, actor, uuid),
);

export const PATCH = withScheduleAccess<{ uuid: string }>("manage", async (companyUuid, actor, request, { uuid }) =>
  updateSchedule(companyUuid, actor, uuid, await parseScheduleInput(request, updateScheduleInput)),
);

export const DELETE = withScheduleAccess<{ uuid: string }>("manage", (companyUuid, actor, _request, { uuid }) =>
  deleteSchedule(companyUuid, actor, uuid),
);
