// src/app/api/proposals/[uuid]/revoke/route.ts
// Proposals API - Revoke (reverse an approved Proposal)
// UUID-Based Architecture: All operations use UUIDs

import { NextRequest } from "next/server";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser, isAgent, hasPermission } from "@/lib/auth";
import { getProposalByUuid, revokeProposal } from "@/services/proposal.service";
import { requireEntityAccess } from "@/services/project-access.service";

type RouteContext = { params: Promise<{ uuid: string }> };

// POST /api/proposals/[uuid]/revoke - Revoke an approved Proposal
export const POST = withErrorHandler<{ uuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    // Revoke requires proposal:write for agents, or a human user
    if (isAgent(auth)) {
      if (!hasPermission(auth, "proposal:write")) {
        return errors.forbidden("Missing permission: proposal:write");
      }
    } else if (!isUser(auth)) {
      return errors.forbidden("Only users or permitted agents can revoke proposals");
    }

    const { uuid } = await context.params;
    await requireEntityAccess(auth, "proposal", uuid, "editor");

    const proposal = await getProposalByUuid(auth.companyUuid, uuid);
    if (!proposal) {
      return errors.notFound("Proposal");
    }

    // Same rule as chorus_pm_revoke_proposal
    if (isAgent(auth) && !hasPermission(auth, "proposal:admin") && proposal.createdByUuid !== auth.actorUuid) {
      return errors.forbidden("You can only revoke your own proposals");
    }

    // Only approved Proposals can be revoked
    if (proposal.status !== "approved") {
      return errors.badRequest("Can only revoke approved proposals");
    }

    const body = await parseBody<{
      reviewNote?: string;
    }>(request);

    const { proposalUuid, closedTasks, deletedDocuments } = await revokeProposal(
      proposal.uuid,
      auth.companyUuid,
      auth.actorUuid,
      body.reviewNote,
      auth,
    );

    return success({ proposalUuid, closedTasks, deletedDocuments });
  }
);
