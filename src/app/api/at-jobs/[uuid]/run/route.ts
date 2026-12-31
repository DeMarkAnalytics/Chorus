import { runAtJobNow } from "@/services/at-job-runner.service";
import { withScheduleAccess } from "../../../schedules/handler";

// Runs a pending job now, or a missed job late.
export const POST = withScheduleAccess<{ uuid: string }>("manage", (companyUuid, actor, _request, { uuid }) =>
  runAtJobNow(companyUuid, actor, uuid),
);
