-- AlterTable
ALTER TABLE "IdeaBranch" ADD COLUMN     "approvalUnread" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "approvedSha" TEXT,
ADD COLUMN     "changesRequested" BOOLEAN,
ADD COLUMN     "checksError" TEXT,
ADD COLUMN     "checksFailed" JSONB,
ADD COLUMN     "checksReadAt" TIMESTAMP(3),
ADD COLUMN     "checksSha" TEXT,
ADD COLUMN     "checksState" TEXT,
ADD COLUMN     "hasConflict" BOOLEAN,
ADD COLUMN     "prRecordedAt" TIMESTAMP(3),
ADD COLUMN     "reviews" JSONB;

-- AlterTable
ALTER TABLE "GitHostConnection" ADD COLUMN     "missingPermissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "GitHostEnvironmentState" ADD COLUMN     "missingPermissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "details" JSONB;

-- CreateTable
CREATE TABLE "PullRequestWatch" (
    "branchUuid" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3),
    "reviewToldAt" TIMESTAMP(3),
    "changesToldSha" TEXT,
    "conflictToldSha" TEXT,
    "checksToldSha" TEXT,
    "approvedToldSha" TEXT,
    "finishedTold" TEXT,
    "readySha" TEXT,
    "readySince" TIMESTAMP(3),
    "readyToldSha" TEXT,
    "readyAssumed" BOOLEAN NOT NULL DEFAULT false,
    "hiddenSha" TEXT,
    "hiddenByUuid" TEXT,

    CONSTRAINT "PullRequestWatch_pkey" PRIMARY KEY ("branchUuid")
);

-- CreateTable
CREATE TABLE "GitHostWatchStart" (
    "companyUuid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "watchedSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitHostWatchStart_pkey" PRIMARY KEY ("companyUuid","hostId")
);

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "blockedPullRequestToldAt" TIMESTAMP(3),
ADD COLUMN     "blockedPullRequestUuid" TEXT;

-- CreateTable
CREATE TABLE "AwaitedPullRequest" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "repoKey" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "hostStatus" TEXT,
    "hostReadAt" TIMESTAMP(3),
    "hostError" TEXT,
    "changesRequested" BOOLEAN,
    "approved" BOOLEAN,

    CONSTRAINT "AwaitedPullRequest_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "AwaitedPullRequest_companyUuid_hostId_repoKey_number_key" ON "AwaitedPullRequest"("companyUuid", "hostId", "repoKey", "number");

-- CreateIndex
CREATE INDEX "Task_blockedPullRequestUuid_idx" ON "Task"("blockedPullRequestUuid");
