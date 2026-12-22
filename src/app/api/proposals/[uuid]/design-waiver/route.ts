// Proposals API - Design waiver: POST waives the design requirement, DELETE undoes it. People only.

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { removeDesignWaiver, waiveDesign } from "@/services/design-plugins/design-gate.service";
import { requireEntityAccess } from "@/services/project-access.service";
import { getProposal } from "@/services/proposal.service";

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid } = await context.params;
  await requireEntityAccess(auth, "proposal", uuid, "editor");
  const body = await parseBody<{ reason?: unknown } | null>(request);
  await waiveDesign(auth, uuid, body?.reason);
  return success(await getProposal(auth.companyUuid, uuid));
});

export const DELETE = withErrorHandler<{ uuid: string }>(async (request: NextRequest, context) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { uuid } = await context.params;
  await requireEntityAccess(auth, "proposal", uuid, "editor");
  await removeDesignWaiver(auth, uuid);
  return success(await getProposal(auth.companyUuid, uuid));
});
