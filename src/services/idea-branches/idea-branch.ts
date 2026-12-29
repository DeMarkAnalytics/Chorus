// The branch an idea's work goes to. Its own module: the delivery and the sets of tasks both need it.
import { prisma } from "@/lib/prisma";
import { featureBranchPolicyFields, resolveIdeaFeatureBranches } from "@/services/idea-feature-branch.service";
import { featureBranchNameFields, featureBranchNameOf } from "./feature-branch-name";

type IdeaDb = Pick<typeof prisma, "idea" | "$queryRaw">;

/** The branch of each of these ideas that uses one feature branch, with the idea's project. An idea that does not use one is left out. */
export async function branchesOfIdeas(db: IdeaDb, companyUuid: string, ideaUuids: string[]): Promise<Map<string, { projectUuid: string; branch: string }>> {
  if (!ideaUuids.length) return new Map();
  const ideas = await db.idea.findMany({
    where: { uuid: { in: ideaUuids }, companyUuid },
    select: { ...featureBranchPolicyFields, projectUuid: true, ...featureBranchNameFields },
  });
  const policies = await resolveIdeaFeatureBranches(companyUuid, ideas, db);
  return new Map(ideas.flatMap((idea) => {
    const name = featureBranchNameOf(idea, policies.get(idea.uuid) ?? null);
    return name ? [[idea.uuid, { projectUuid: idea.projectUuid, branch: name.name }] as const] : [];
  }));
}

/** null: the idea does not use one feature branch. `projectUuid`: the idea counts only in this project. */
export async function branchOfIdea(db: IdeaDb, companyUuid: string, ideaUuid: string, projectUuid?: string): Promise<string | null> {
  const found = (await branchesOfIdeas(db, companyUuid, [ideaUuid])).get(ideaUuid);
  return found && (projectUuid === undefined || found.projectUuid === projectUuid) ? found.branch : null;
}
