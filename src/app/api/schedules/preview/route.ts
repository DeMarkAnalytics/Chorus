import { previewNextRuns } from "@/services/schedule.service";
import { withScheduleAccess } from "../handler";
import { cadenceInput, parseScheduleInput } from "../input";

export const POST = withScheduleAccess("manage", async (companyUuid, actor, request) => {
  const { cron, timezone } = await parseScheduleInput(request, cadenceInput);
  return previewNextRuns(companyUuid, actor, cron, timezone);
});
