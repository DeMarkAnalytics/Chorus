import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, parseObjectBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { setProposalTaskSets } from "@/services/proposal.service";

const bodySchema = z.object({
  sets: z.array(z.object({
    title: z.string(),
    reason: z.string().optional(),
    taskDraftUuids: z.array(z.string()),
  })),
});

export const PUT = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "proposal:write");
  if (denied) return denied;
  const { uuid } = await params;
  const { projectUuid } = await requireEntityAccess(auth, "proposal", uuid, "editor");

  const parsed = bodySchema.safeParse(await parseObjectBody(request));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError("VALIDATION_ERROR", `${issue.path.join(".")}: ${issue.message}`, 422);
  }

  const proposal = await setProposalTaskSets(uuid, auth.companyUuid, projectUuid, parsed.data.sets);
  return success({ proposalUuid: proposal.uuid, taskSetDrafts: proposal.taskSetDrafts });
});
