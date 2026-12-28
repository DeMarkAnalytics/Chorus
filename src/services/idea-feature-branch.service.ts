import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import { prisma } from "@/lib/prisma";
import { fixFeatureBranchName } from "@/services/idea-branches/feature-branch-name";
import { findStartedTasks, type ResearchDb } from "@/services/research-eligibility.service";
import type { AuthContext } from "@/types/auth";

export interface IdeaFeatureBranch {
  /** This idea has its own feature branch. */
  enabled: boolean;
  /** Themes only: the default for child ideas. */
  childDefault: boolean | null;
  /** Where `enabled` comes from, or `childDefault` on a theme. */
  source: "idea" | "theme" | "project" | "started";
  /** Set when `source` is "theme". */
  theme: { uuid: string; title: string } | null;
  /** The idea's own choice; null = use the default. */
  choice: boolean | null;
  setByType: "user" | "agent" | null;
  /** Work has started. */
  fixed: boolean;
}

type IdeaDb = Pick<typeof prisma, "idea">;
type BranchDefault = Pick<IdeaFeatureBranch, "source" | "theme"> & { value: boolean };

const ancestorFields = { uuid: true, title: true, parentUuid: true, isContainer: true, useFeatureBranch: true } as const;
export const featureBranchPolicyFields = {
  ...ancestorFields,
  useFeatureBranchSetByType: true,
  featureBranchAtStart: true,
  project: { select: { featureBranchPerIdea: true } },
} as const;

type Ancestor = {
  uuid: string;
  title: string;
  parentUuid: string | null;
  isContainer: boolean;
  useFeatureBranch: boolean | null;
};
type PolicyIdea = Ancestor & {
  useFeatureBranchSetByType: string | null;
  featureBranchAtStart: boolean | null;
  project: { featureBranchPerIdea: boolean };
};

/** Whether an idea has its own feature branch, and why. Null when the idea does not exist. */
export async function getIdeaFeatureBranch(
  companyUuid: string,
  ideaUuid: string,
  db: IdeaDb = prisma,
): Promise<IdeaFeatureBranch | null> {
  const idea = await db.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid },
    select: featureBranchPolicyFields,
  });
  if (!idea) return null;
  return (await resolveIdeaFeatureBranches(companyUuid, [idea], db)).get(ideaUuid)!;
}

/** Resolve inherited choices with one read per missing level of the ancestor graph. */
export async function resolveIdeaFeatureBranches(
  companyUuid: string, ideas: PolicyIdea[], db: IdeaDb,
): Promise<Map<string, IdeaFeatureBranch>> {
  const known = new Map<string, Ancestor | null>(ideas.map((idea) => [idea.uuid, idea]));
  const defaults = new Map<string, BranchDefault>();
  let pending = ideas.flatMap((idea) =>
    idea.useFeatureBranch === null && (idea.featureBranchAtStart === null || idea.isContainer)
      ? [{ idea, cursor: idea.parentUuid, seen: new Set([idea.uuid]) }]
      : [],
  );
  while (pending.length) {
    const missing = [...new Set(pending.flatMap(({ cursor }) => cursor && !known.has(cursor) ? [cursor] : []))];
    if (missing.length) {
      const rows = await db.idea.findMany({ where: { companyUuid, uuid: { in: missing } }, select: ancestorFields });
      for (const uuid of missing) known.set(uuid, null);
      for (const row of rows) known.set(row.uuid, row);
    }
    pending = pending.filter((walk) => {
      const { idea, cursor, seen } = walk;
      const ancestor = cursor && !seen.has(cursor) ? known.get(cursor) : null;
      if (ancestor?.isContainer && ancestor.useFeatureBranch !== null) {
        defaults.set(idea.uuid, { value: ancestor.useFeatureBranch, source: "theme", theme: { uuid: ancestor.uuid, title: ancestor.title } });
        return false;
      }
      if (!ancestor) return false;
      seen.add(ancestor.uuid);
      walk.cursor = ancestor.parentUuid;
      return true;
    });
  }
  return new Map(ideas.map((idea) => [idea.uuid, featureBranchPolicy(idea, defaults.get(idea.uuid))]));
}

function featureBranchPolicy(idea: PolicyIdea, inherited: BranchDefault | undefined): IdeaFeatureBranch {
  const { useFeatureBranch: choice, featureBranchAtStart: atStart, isContainer } = idea;
  const own = { choice, setByType: idea.useFeatureBranchSetByType as IdeaFeatureBranch["setByType"], fixed: atStart !== null };
  if (atStart !== null && !isContainer) {
    return { enabled: atStart, childDefault: null, source: atStart === choice ? "idea" : "started", theme: null, ...own };
  }

  const { value, source, theme } = choice !== null
    ? { value: choice, source: "idea" as const, theme: null }
    : inherited ?? { value: idea.project.featureBranchPerIdea, source: "project" as const, theme: null };
  return isContainer
    ? { enabled: atStart ?? false, childDefault: value, source, theme, ...own }
    : { enabled: value, childDefault: null, source, theme, ...own };
}

// ===== Changing the choice =====

/** `details.reason` of the refusal after work has started. */
export const FEATURE_BRANCH_FIXED = "feature_branch_fixed";

/** What to store for a choice. Anything that is not a person counts as an agent; clearing the choice clears who set it. */
export function featureBranchChoiceData(useFeatureBranch: boolean | null, actorType: string | undefined) {
  return {
    useFeatureBranch,
    useFeatureBranchSetByType: useFeatureBranch === null ? null : actorType === "user" ? "user" : "agent",
  };
}

/** Throws 409 when the choice is fixed, or when an agent would change a person's choice. The stored value always passes. */
export function assertFeatureBranchEditable(
  idea: {
    useFeatureBranch: boolean | null;
    useFeatureBranchSetByType: string | null;
    featureBranchAtStart: boolean | null;
    isContainer: boolean;
  },
  useFeatureBranch: boolean | null | undefined,
  actorType: string | undefined,
): void {
  if (useFeatureBranch === undefined || idea.useFeatureBranch === useFeatureBranch) return;
  if (!idea.isContainer && idea.featureBranchAtStart !== null) {
    throw new ApiError(
      "CONFLICT", "Work on this idea has started, so its feature branch choice can't be changed", 409, { reason: FEATURE_BRANCH_FIXED },
    );
  }
  if (actorType !== "user" && idea.useFeatureBranchSetByType === "user") {
    throw new ApiError("CONFLICT", "A person set whether this idea uses a feature branch. Ask a person to change it", 409);
  }
}

/** Checks a change to the project's default and returns the data to store. Callers check `manage_project` first. */
export function resolveProjectFeatureBranchUpdate(
  auth: AuthContext,
  { featureBranchPerIdea }: { featureBranchPerIdea?: unknown },
): { featureBranchPerIdea?: boolean } {
  if (featureBranchPerIdea === undefined) return {};
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Only people can change a project's feature branch setting", 403);
  if (typeof featureBranchPerIdea !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "featureBranchPerIdea must be a boolean", 422);
  }
  return { featureBranchPerIdea };
}

// ===== Fixing the choice when work starts =====

type IdeaScope = { companyUuid: string; projectUuid: string };

/**
 * Locks the ideas whose choice is not fixed yet, and `linkUuid` in any case.
 * Lock order on every path: project (where one is taken), ideas by uuid, tasks.
 */
export async function lockIdeasToFix(
  tx: ResearchDb,
  { companyUuid, projectUuid }: IdeaScope,
  ideaUuids: string[],
  linkUuid: string | null = null,
): Promise<string[]> {
  if (!ideaUuids.length) return [];
  const rows = await tx.$queryRaw<{ uuid: string }[]>`SELECT "uuid" FROM "Idea"
    WHERE "companyUuid" = ${companyUuid} AND "projectUuid" = ${projectUuid} AND "uuid" = ANY(${ideaUuids}::text[])
      AND ("featureBranchAtStart" IS NULL OR "uuid" = ${linkUuid})
    ORDER BY "uuid" FOR UPDATE`;
  return rows.map((row) => row.uuid);
}

/**
 * Stores the choice and the branch name in use on each of these ideas that has no choice stored yet. Call inside the transaction that starts
 * the work, holding the project lock, and call the result after the commit.
 */
export async function fixIdeaFeatureBranches(
  tx: ResearchDb,
  { companyUuid, projectUuid }: IdeaScope,
  ideaUuids: string[],
): Promise<() => void> {
  const fixed: string[] = [];
  for (const uuid of await lockIdeasToFix(tx, { companyUuid, projectUuid }, ideaUuids)) {
    const branch = await getIdeaFeatureBranch(companyUuid, uuid, tx);
    if (!branch) continue;
    // Raw, so that `updatedAt` stays: a start is not an edit of the idea.
    await tx.$executeRaw`UPDATE "Idea" SET "featureBranchAtStart" = ${branch.enabled} WHERE "uuid" = ${uuid}`;
    await fixFeatureBranchName(tx, uuid);
    fixed.push(uuid);
  }
  return () => {
    for (const entityUuid of fixed) eventBus.emitChange({ companyUuid, projectUuid, entityType: "idea", entityUuid, action: "updated" });
  };
}

/** The inputs of a proposal. The column is unchecked JSON. */
export function inputUuidsOf(proposal: { inputUuids: unknown } | null): string[] {
  return Array.isArray(proposal?.inputUuids) ? proposal.inputUuids.filter((id): id is string => typeof id === "string") : [];
}

/**
 * After a move into this project: fixes the choice of these ideas where a proposal of theirs has started work.
 * Call inside the move's transaction, holding this project's lock, and call the result after the commit.
 */
export async function fixIdeasWithStartedWork(
  tx: ResearchDb,
  scope: IdeaScope,
  ideaUuids: string[],
): Promise<() => void> {
  const open = await tx.idea.findMany({
    where: { ...scope, uuid: { in: ideaUuids }, featureBranchAtStart: null }, select: { uuid: true },
  });
  if (!open.length) return () => {};
  const proposals = await tx.proposal.findMany({
    where: { ...scope, inputType: "idea", OR: open.map(({ uuid }) => ({ inputUuids: { array_contains: [uuid] } })) },
    select: { uuid: true, inputUuids: true },
  });
  const tasks = proposals.length ? await tx.task.findMany({
    where: { ...scope, proposalUuid: { in: proposals.map(({ uuid }) => uuid) }, isDesign: false },
    select: { uuid: true, status: true, proposalUuid: true },
  }) : [];
  const startedTasks = await findStartedTasks(tx, scope, tasks);
  const startedProposals = new Set(tasks.filter(({ uuid }) => startedTasks.has(uuid)).map(({ proposalUuid }) => proposalUuid));
  const started = new Set(proposals.filter(({ uuid }) => startedProposals.has(uuid)).flatMap(inputUuidsOf));
  return fixIdeaFeatureBranches(tx, scope, open.map(({ uuid }) => uuid).filter((uuid) => started.has(uuid)));
}
