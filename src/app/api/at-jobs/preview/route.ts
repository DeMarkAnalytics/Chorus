import { resolveAtJobTime } from "@/services/at-job.service";
import { withScheduleAccess } from "../../schedules/handler";
import { atTimeInput, parseAtJobInput } from "../input";

export const POST = withScheduleAccess("manage", async (companyUuid, actor, request) =>
  resolveAtJobTime(companyUuid, actor, await parseAtJobInput(request, atTimeInput)),
);
