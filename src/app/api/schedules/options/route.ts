import { listScheduleOptions } from "@/services/schedule.service";
import { withScheduleAccess } from "../handler";

// With a project it lists the possible assignees, which only the editor needs.
export const GET = withScheduleAccess(
  (request) => request.nextUrl.searchParams.has("projectUuid") ? "manage" : "view",
  async (companyUuid, actor, request, _params, canManage) => {
    const options = await listScheduleOptions(companyUuid, actor, request.nextUrl.searchParams.get("projectUuid") ?? undefined);
    return canManage ? options : { ...options, projects: options.projects.map((project) => ({ ...project, canEdit: false })) };
  },
);
