import { listRuns } from "@/services/schedule.service";
import { withScheduleAccess } from "../../handler";

export const GET = withScheduleAccess<{ uuid: string }>("view", (companyUuid, actor, _request, { uuid }) =>
  listRuns(companyUuid, actor, uuid),
);
