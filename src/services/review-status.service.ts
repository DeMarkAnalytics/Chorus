import en from "../../messages/en.json";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import type { AuthContext } from "@/types/auth";
import { requireEntityAccess } from "./project-access.service";
import { getReviewVersion, resolveWorkAuthors, reviewTeamFor, type ReviewTarget } from "./review-verdict.service";

export type ReviewStatusTarget = {
  targetType: "task" | "proposal";
  targetUuid: string;
};

type ScopedTarget = ReviewStatusTarget & Pick<ReviewTarget, "companyUuid">;
type ReviewState = "independent_pass" | "self_pass_only" | "no_current_pass";
type ReviewWarningCode = Exclude<ReviewState, "independent_pass">;
export type ReviewWarning = { code: ReviewWarningCode; message: string };
type ReviewStatus = { applies: boolean; state: ReviewState };

async function readReviewStatus(db: ExtendedTransactionClient, target: ScopedTarget) {
  const [version, team, authors] = await Promise.all([
    getReviewVersion(db, target),
    reviewTeamFor(target, db),
    resolveWorkAuthors(db, target),
  ]);

  const applies = team?.roles.review.some(({ eligible, agentUuid }) =>
    eligible && !authors.some(({ type, uuid }) => type === "agent" && uuid === agentUuid),
  ) ?? false;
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
    orderBy: [{ createdAt: "desc" }, { comment: { id: "desc" } }],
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
  await requireEntityAccess(auth, target.targetType, target.targetUuid, "viewer");
  return readReviewStatus(prisma, { ...target, companyUuid: auth.companyUuid });
}

/** Internal to write paths that already authorized and locked the target. */
export async function getReviewWarningInTx(db: ExtendedTransactionClient, target: ScopedTarget): Promise<ReviewWarning | undefined> {
  const { warningCode } = await readReviewStatus(db, target);
  if (warningCode) return { code: warningCode, message: en.reviewWarnings[warningCode] };
}
