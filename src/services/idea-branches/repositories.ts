// Repositories as people and agents give them, and the list of them that a proposal carries to its idea.
import { ApiError } from "@/lib/api-handler";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { listGitHosts } from "@/services/git-hosts/registry";
import { lockIdeasToFix } from "@/services/idea-feature-branch.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";

export interface ProposalRepository {
  hostId: string;
  /** "Owner/Name" as written. */
  repo: string;
  url: string;
}

export const MAX_PROPOSAL_REPOSITORIES = 20;

/** `details.reason` of a refusal. The proposal page translates it. */
export type RepositoryRefusal = "unknown_host" | "invalid" | "duplicate" | "too_many";
const refusal = (reason: RepositoryRefusal, message: string) => new ApiError("VALIDATION_ERROR", message, 422, { reason });

export const gitHostNames = () => listGitHosts().map((host) => host.displayName);

// "gitlab.com/a/b" and "git@gitlab.com:a/b" name another host. "web", "a/b/c" and a link to a pull request on a known host don't.
function namesOtherHost(input: string): boolean {
  const [domain] = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^[^@/]*@/, "").split(/[/:]/);
  return domain.includes(".") && !listGitHosts().some((host) => domain === host.domain || domain.endsWith(`.${host.domain}`));
}

export function parseRepository(input: string) {
  for (const host of listGitHosts()) {
    const found = host.parseRepository(input);
    if (found) return { host, ...found, repoKey: found.repo.toLowerCase() };
  }
  throw refusal(namesOtherHost(input) ? "unknown_host" : "invalid", `Unknown repository. Give it as Owner/Name, or as a link on ${gitHostNames().join(" or ")}.`);
}

/** The stored list. The column is unchecked JSON, and null until a list is set. */
export const storedRepositories = (value: unknown): ProposalRepository[] => (Array.isArray(value) ? value : []);

const isSame = (a: ProposalRepository, b: ProposalRepository) => a.hostId === b.hostId && a.repo.toLowerCase() === b.repo.toLowerCase();

export function withRepositories(list: ProposalRepository[], inputs: string[]): ProposalRepository[] {
  const next = [...list];
  for (const input of inputs) {
    const { host, repo, url } = parseRepository(input);
    const added = { hostId: host.id, repo, url };
    if (next.some((entry) => isSame(entry, added))) throw refusal("duplicate", `${repo} is in the list already`);
    if (next.length >= MAX_PROPOSAL_REPOSITORIES) throw refusal("too_many", `A proposal can list up to ${MAX_PROPOSAL_REPOSITORIES} repositories`);
    next.push(added);
  }
  return next;
}

export const withoutRepository = (list: ProposalRepository[], url: string) => list.filter((entry) => entry.url !== url);

type ApprovedProposal = { uuid: string; companyUuid: string; projectUuid: string; inputType: string; inputUuids: unknown };

/** Locks the proposal's direct idea. Null when there is none, or when it is gone or in another project. */
export async function lockIdeaOfProposal(tx: ExtendedTransactionClient, proposal: ApprovedProposal): Promise<string | null> {
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  return ideaUuid && (await lockIdeasToFix(tx, proposal, [ideaUuid], ideaUuid)).length ? ideaUuid : null;
}

/** Approval: copies the list to the idea. One that the idea has already keeps its origin. Returns the idea if it changed. */
export async function copyRepositoriesToIdea(
  tx: ExtendedTransactionClient,
  proposal: ApprovedProposal & { repositories: unknown },
  approver: { type: string; uuid: string },
): Promise<string | null> {
  const repositories = storedRepositories(proposal.repositories);
  const ideaUuid = repositories.length ? await lockIdeaOfProposal(tx, proposal) : null;
  if (!ideaUuid) return null;
  const now = Date.now();
  const { count } = await tx.ideaRepository.createMany({
    data: repositories.map(({ hostId, repo, url }, index) => ({
      companyUuid: proposal.companyUuid, ideaUuid, hostId, repo, repoKey: repo.toLowerCase(), url, proposalUuid: proposal.uuid,
      addedByType: approver.type, addedByUuid: approver.uuid,
      // The idea lists its repositories by time, so this keeps the order of the proposal.
      createdAt: new Date(now + index),
    })),
    skipDuplicates: true,
  });
  return count ? ideaUuid : null;
}

/** Revoking: removes what the approval added and nobody used. Call it while holding the lock of `lockIdeaOfProposal`. */
export async function removeCopiedRepositories(tx: ExtendedTransactionClient, proposal: ApprovedProposal, ideaUuid: string): Promise<boolean> {
  const { count } = await tx.ideaRepository.deleteMany({
    where: { companyUuid: proposal.companyUuid, ideaUuid, proposalUuid: proposal.uuid, branches: { none: {} } },
  });
  return count > 0;
}
