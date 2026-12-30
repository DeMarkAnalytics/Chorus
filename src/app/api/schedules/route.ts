import { createSchedule, listSchedules } from "@/services/schedule.service";
import { withScheduleAccess } from "./handler";
import { createScheduleInput, parseScheduleInput } from "./input";

export const GET = withScheduleAccess("view", (companyUuid, actor, request) =>
  listSchedules(companyUuid, actor, { projectUuid: request.nextUrl.searchParams.get("projectUuid") ?? undefined }),
);

export const POST = withScheduleAccess("manage", async (companyUuid, actor, request) =>
  createSchedule(companyUuid, actor, await parseScheduleInput(request, createScheduleInput)),
);
