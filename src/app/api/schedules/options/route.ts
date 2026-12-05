import { listScheduleOptions } from "@/services/schedule.service";
import { withScheduleAccess } from "../handler";

export const GET = withScheduleAccess((companyUuid, actor, request) =>
  listScheduleOptions(companyUuid, actor, request.nextUrl.searchParams.get("projectUuid") ?? undefined),
);
