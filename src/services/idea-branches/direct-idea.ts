// The direct idea of a task. Its own module: the delivery service and the branch views both need it, and the views read the delivery service.
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";

type TaskLink = { uuid: string; ideaUuid: string | null; proposalUuid: string | null };

/** The direct idea of each task, by the rule of `resolveDirectIdeaUuid`. The idea may be gone or in another project: callers check that. */
export async function directIdeasOfTasks(
  db: Pick<ExtendedTransactionClient, "proposal">,
  companyUuid: string,
  tasks: TaskLink[],
): Promise<Map<string, string | null>> {
  const proposalUuids = [...new Set(tasks.flatMap((task) => (!task.ideaUuid && task.proposalUuid) || []))];
  const proposals = proposalUuids.length
    ? await db.proposal.findMany({ where: { companyUuid, uuid: { in: proposalUuids } }, select: { uuid: true, inputType: true, inputUuids: true } })
    : [];
  const ideaOf = new Map(proposals.map((proposal) => [proposal.uuid, directIdeaUuidOfProposal(proposal)]));
  return new Map(tasks.map((task) => [task.uuid, task.ideaUuid ?? ideaOf.get(task.proposalUuid ?? "") ?? null]));
}
