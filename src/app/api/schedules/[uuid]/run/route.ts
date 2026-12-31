import { runNow } from "@/services/schedule-runner.service";
import { withScheduleAccess } from "../../handler";

export const POST = withScheduleAccess<{ uuid: string }>("manage", (companyUuid, actor, _request, { uuid }) =>
  runNow(companyUuid, actor, uuid),
);
