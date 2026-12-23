import { ApiError } from "@/lib/api-handler";
import type { TransactionClient } from "@/lib/prisma";

// The proposal is the first lock shared by child creation, moves, and revocation.
export async function lockProposalForLinkedWrite(
  tx: Pick<TransactionClient, "$queryRaw">,
  scope: { proposalUuid: string; companyUuid: string; projectUuid: string; expectedProposalStatus?: string },
) {
  const [proposal] = await tx.$queryRaw<{ status: string }[]>`
    SELECT "status" FROM "Proposal"
    WHERE "uuid" = ${scope.proposalUuid} AND "companyUuid" = ${scope.companyUuid}
      AND "projectUuid" = ${scope.projectUuid}
    FOR UPDATE`;
  if (!proposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
  if (scope.expectedProposalStatus !== undefined && proposal.status !== scope.expectedProposalStatus) {
    throw new ApiError("CONFLICT", "Proposal status changed. Refresh and try again.", 409);
  }
  return proposal;
}
