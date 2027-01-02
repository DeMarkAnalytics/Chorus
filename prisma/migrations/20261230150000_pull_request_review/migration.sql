-- AlterTable
ALTER TABLE "NotificationPreference" ADD COLUMN     "pullRequests" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "IdeaBranch" ADD COLUMN     "reportedCanMerge" BOOLEAN,
ADD COLUMN     "reportedFiles" INTEGER,
ADD COLUMN     "reportedHeadSha" TEXT,
ADD COLUMN     "reportedLines" INTEGER;

-- CreateTable
CREATE TABLE "IdeaFinalReview" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "ideaUuid" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "commentUuid" TEXT,
    "pullRequests" JSONB NOT NULL,
    "recordedByType" TEXT NOT NULL,
    "recordedByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdeaFinalReview_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "PullRequestReviewState" (
    "branchUuid" TEXT NOT NULL,
    "reviewedSha" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "unreviewedSince" TIMESTAMP(3),
    "unreviewedToldAt" TIMESTAMP(3),
    "readyToldAt" TIMESTAMP(3),
    "sizeToldAt" TIMESTAMP(3),

    CONSTRAINT "PullRequestReviewState_pkey" PRIMARY KEY ("branchUuid")
);

-- CreateTable
CREATE TABLE "IdeaReviewGroup" (
    "ideaUuid" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "finalAskedAt" TIMESTAMP(3),
    "canLeaveSince" TIMESTAMP(3),
    "leaveDraftToldAt" TIMESTAMP(3),

    CONSTRAINT "IdeaReviewGroup_pkey" PRIMARY KEY ("ideaUuid","branch")
);

-- CreateIndex
CREATE UNIQUE INDEX "IdeaFinalReview_commentUuid_key" ON "IdeaFinalReview"("commentUuid");

-- CreateIndex
CREATE INDEX "IdeaFinalReview_ideaUuid_branch_idx" ON "IdeaFinalReview"("ideaUuid", "branch");

