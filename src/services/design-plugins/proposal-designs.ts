import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const log = logger.child({ module: "design-plugins" });

/**
 * Which of these proposals have a design that an approval checks: one that is linked now, or one that was linked
 * when the proposal was submitted. The approve window asks for the check only for these.
 *
 * It checks no access of its own: the caller has already decided that the reader may see these proposals.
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

/**
 * The same for one proposal, read by its ID. Never throws: after a failed read the answer is yes, so the page still
 * opens and the approve window asks the server, which decides.
 */
export async function proposalHasDesigns(companyUuid: string, proposalUuid: string): Promise<boolean> {
  try {
    const proposal = await prisma.proposal.findFirst({
      where: { uuid: proposalUuid, companyUuid },
      select: { uuid: true, submittedDesigns: true },
    });
    return !!proposal && (await proposalsWithDesigns(companyUuid, [proposal])).has(proposal.uuid);
  } catch (error) {
    log.warn({ err: error, proposalUuid }, "Could not tell whether the proposal has designs");
    return true;
  }
}
