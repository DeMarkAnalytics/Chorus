import { runNow } from "@/services/schedule-runner.service";
import { withScheduleAccess } from "../../handler";

export const POST = withScheduleAccess<{ uuid: string }>((companyUuid, actor, _request, { uuid }) =>
  runNow(companyUuid, actor, uuid),
);
