// The branch an idea's work goes to. Its own module: the delivery and the sets of tasks both need it.
import { prisma } from "@/lib/prisma";
import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { featureBranchNameFields, featureBranchNameOf } from "./feature-branch-name";

/** null: the idea does not use one feature branch. `projectUuid`: the idea counts only in this project. */
export async function branchOfIdea(
  db: Pick<typeof prisma, "idea">, companyUuid: string, ideaUuid: string, projectUuid?: string,
): Promise<string | null> {
  const idea = await db.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid, ...(projectUuid !== undefined && { projectUuid }) },
    select: { uuid: true, title: true, ...featureBranchNameFields },
  });
  if (!idea) return null;
  return featureBranchNameOf(idea, await getIdeaFeatureBranch(companyUuid, ideaUuid, db))?.name ?? null;
}
