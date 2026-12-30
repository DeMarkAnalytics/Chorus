import messages from "../../messages/en.json";
import { withProductName } from "@/i18n/product-name";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { ProjectNotFoundError, canActorAccessProject, requireProjectAccess, resolveEntityProjectUuid } from "./project-access.service";
import { getReviewVersion, resolveWorkAuthors, reviewTeamFor, type ReviewTarget } from "./review-verdict.service";

export type ReviewStatusTarget = {
  targetType: "task" | "proposal";
  targetUuid: string;
};

type ScopedTarget = ReviewStatusTarget & Pick<ReviewTarget, "companyUuid">;
type ReviewLocation = { projectUuid: string; taskIdeaUuid?: string | null };
type ReviewState = "independent_pass" | "self_pass_only" | "no_current_pass";
type ReviewWarningCode = Exclude<ReviewState, "independent_pass">;
export type ReviewWarning = { code: ReviewWarningCode; message: string };
type ReviewStatus = { applies: boolean; state: ReviewState };

async function readReviewStatus(db: ExtendedTransactionClient, target: ScopedTarget, location: ReviewLocation) {
  const [version, team, authors] = await Promise.all([
    getReviewVersion(db, target),
    reviewTeamFor(target, db, location.taskIdeaUuid),
    resolveWorkAuthors(db, target),
  ]);

  const reviewer = team?.roles.review.find(({ eligible, agentUuid }) =>
    eligible && !authors.some(({ type, uuid }) => type === "agent" && uuid === agentUuid),
  );
  // Team members share an owner. For cross-project lineage, check that the
  // reviewer can post a verdict on the target.
  const applies = Boolean(reviewer && team && (
    team.projectUuid === location.projectUuid ||
    await canActorAccessProject(target.companyUuid, { type: "agent", uuid: reviewer.agentUuid }, location.projectUuid, "editor", db)
  ));
  const lastSubmission = target.targetType === "proposal" ? await db.activity.findFirst({
    where: { ...target, action: "submitted" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { createdAt: true },
  }) : null;

  const verdicts = await db.reviewVerdict.findMany({
    where: {
      ...target,
      OR: [
        ...(version ? [
          { reviewedVersion: version },
          { verdict: "fail", currentVersionOnFail: version },
        ] : []),
        ...(target.targetType === "proposal" ? [{
          reviewedVersion: null,
          ...(lastSubmission && { createdAt: { gt: lastSubmission.createdAt } }),
        }] : []),
      ],
    },
    // Verdict writers hold the target lock before inserting the comment.
    orderBy: { comment: { id: "desc" } },
    select: { verdict: true, relation: true },
  });

  let state: ReviewState = "no_current_pass";
  let hasSelfPass = false;
  for (const { verdict, relation } of verdicts) {
    if (verdict === "fail") break;
    if (relation === "independent") {
      state = "independent_pass";
      break;
    }
    state = "self_pass_only";
    if (relation === "self") hasSelfPass = true;
  }
  const warningCode: ReviewWarningCode | undefined = applies && state !== "independent_pass"
    ? hasSelfPass ? "self_pass_only" : "no_current_pass"
    : undefined;
  return { status: { applies, state } satisfies ReviewStatus, warningCode };
}

export async function getReviewStatus(auth: AuthContext, target: ReviewStatusTarget): Promise<ReviewStatus> {
  return (await getReviewStatusForDialog(auth, target)).status;
}

export async function getReviewStatusForDialog(auth: AuthContext, target: ReviewStatusTarget) {
  const { companyUuid } = auth;
  const { targetType, targetUuid } = target;
  // A target can move between projects. Authorize and read the same snapshot.
  return prisma.$transaction(async (tx) => {
    const projectUuid = await resolveEntityProjectUuid(companyUuid, targetType, targetUuid, tx);
    if (!projectUuid) throw new ProjectNotFoundError(targetType);
    await requireProjectAccess(auth, projectUuid, "viewer", tx);
    return readReviewStatus(tx, { ...target, companyUuid }, { projectUuid });
  }, { isolationLevel: "RepeatableRead" });
}

/** Internal to write paths that already authorized and locked the target. */
export async function getReviewWarningInTx(
  db: ExtendedTransactionClient, target: ScopedTarget, location: ReviewLocation,
): Promise<ReviewWarning | undefined> {
  const { warningCode } = await readReviewStatus(db, target, location);
  if (warningCode) return { code: warningCode, message: withProductName(messages.reviewWarnings[warningCode]) };
}
