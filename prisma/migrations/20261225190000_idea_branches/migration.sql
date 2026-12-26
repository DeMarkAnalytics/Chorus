-- CreateTable
CREATE TABLE "IdeaRepository" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "ideaUuid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "repoKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "proposalUuid" TEXT,
    "addedByType" TEXT NOT NULL,
    "addedByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdeaRepository_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "IdeaBranch" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "repositoryUuid" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "prNumber" INTEGER,
    "prUrl" TEXT,
    "reportedStatus" TEXT,
    "reportedByType" TEXT,
    "reportedByUuid" TEXT,
    "reportedAt" TIMESTAMP(3),
    "hostStatus" TEXT,
    "hostReadAt" TIMESTAMP(3),
    "hostCheckedAt" TIMESTAMP(3),
    "hostError" TEXT,
    "headSha" TEXT,
    "additions" INTEGER,
    "deletions" INTEGER,
    "changedFiles" INTEGER,
    "mergedAt" TIMESTAMP(3),
    "canMerge" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdeaBranch_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "IdeaBranchTask" (
    "branchUuid" TEXT NOT NULL,
    "taskUuid" TEXT NOT NULL,

    CONSTRAINT "IdeaBranchTask_pkey" PRIMARY KEY ("branchUuid","taskUuid")
);

-- CreateIndex
CREATE INDEX "IdeaRepository_companyUuid_idx" ON "IdeaRepository"("companyUuid");

-- CreateIndex
CREATE UNIQUE INDEX "IdeaRepository_ideaUuid_hostId_repoKey_key" ON "IdeaRepository"("ideaUuid", "hostId", "repoKey");

-- CreateIndex
CREATE INDEX "IdeaBranch_companyUuid_idx" ON "IdeaBranch"("companyUuid");

-- CreateIndex
CREATE UNIQUE INDEX "IdeaBranch_repositoryUuid_prNumber_key" ON "IdeaBranch"("repositoryUuid", "prNumber");

-- CreateIndex
CREATE INDEX "IdeaBranchTask_taskUuid_idx" ON "IdeaBranchTask"("taskUuid");

-- One record per branch while it has no pull request. Prisma can't express a partial index.
CREATE UNIQUE INDEX "IdeaBranch_repositoryUuid_branch_without_pr_key" ON "IdeaBranch"("repositoryUuid", "branch") WHERE "prNumber" IS NULL;
