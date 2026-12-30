import { createAtJob, listAtJobs, type AtJobStateFilter } from "@/services/at-job.service";
import { withScheduleAccess } from "../schedules/handler";
import { createAtJobInput, parseAtJobInput } from "./input";

// The service rejects an unknown state with a 400 naming the allowed values.
export const GET = withScheduleAccess("view", (companyUuid, actor, request) => {
  const params = request.nextUrl.searchParams;
  return listAtJobs(companyUuid, actor, {
    projectUuid: params.get("projectUuid") ?? undefined,
    state: (params.get("state") ?? undefined) as AtJobStateFilter | undefined,
  });
});

export const POST = withScheduleAccess("manage", async (companyUuid, actor, request) =>
  createAtJob(companyUuid, actor, await parseAtJobInput(request, createAtJobInput)),
);
