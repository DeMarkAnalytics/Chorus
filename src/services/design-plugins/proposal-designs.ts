import { prisma } from "@/lib/prisma";

/**
 * Which of these proposals have a design that an approval checks: one that is linked now, or one that was linked
 * when the proposal was submitted. The approve window asks for the check only for these.
 */
export async function proposalsWithDesigns(
  companyUuid: string,
  proposals: { uuid: string; submittedDesigns: unknown }[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const proposal of proposals) {
    if (Array.isArray(proposal.submittedDesigns) && proposal.submittedDesigns.length > 0) found.add(proposal.uuid);
  }
  const open = proposals.filter((proposal) => !found.has(proposal.uuid)).map((proposal) => proposal.uuid);
  if (open.length) {
    const linked = await prisma.designLink.findMany({
      where: { companyUuid, proposalUuid: { in: open } },
      select: { proposalUuid: true },
      distinct: ["proposalUuid"],
    });
    for (const link of linked) if (link.proposalUuid) found.add(link.proposalUuid);
  }
  return found;
}

/** The same for one proposal, read by its ID. */
export async function proposalHasDesigns(companyUuid: string, proposalUuid: string): Promise<boolean> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
    select: { uuid: true, submittedDesigns: true },
  });
  return !!proposal && (await proposalsWithDesigns(companyUuid, [proposal])).has(proposal.uuid);
}
